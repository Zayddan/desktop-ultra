package worker

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"desktop-ultra/internal/admin"
)

// sudoPrompt is what we ask sudo to print when it wants the password, so
// we know exactly when (and how many times) it asks. No % escapes.
const sudoPrompt = "[desktop-ultra-sudo-prompt]"

var errAdminRequired = httpError{status: http.StatusForbidden, msg: "administrative access required", code: "admin_required"}

// adminSession is the root helper started through sudo for this session.
type adminSession struct {
	cmd     *exec.Cmd
	stdin   io.WriteCloser
	writeMu sync.Mutex
	nextID  atomic.Int64
	// for the inactivity lock: last operation the user asked for, and
	// operations still running
	lastUse  atomic.Int64
	inflight atomic.Int32

	mu      sync.Mutex
	pending map[int64]chan admin.Response
	closed  bool
}

type adminState struct {
	mu       sync.Mutex
	sess     *adminSession
	failures []time.Time

	probeOnce sync.Once
	nopasswd  bool
}

// noPassword reports whether sudo works without a password for this user
// (NOPASSWD, typical for key-only accounts). Checked once per session, and
// only when asked: sudo logs every check.
func (a *adminState) noPassword() bool {
	if os.Geteuid() == 0 {
		return true
	}
	a.probeOnce.Do(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "sudo", "-n", "-k", "true")
		cmd.Env = []string{"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL=C"}
		a.nopasswd = cmd.Run() == nil
	})
	return a.nopasswd
}

func (a *adminState) current() *adminSession {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.sess != nil && a.sess.isClosed() {
		a.sess = nil
	}
	return a.sess
}

func (s *adminSession) isClosed() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closed
}

func (s *adminSession) shutdown() {
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return
	}
	s.closed = true
	for id, ch := range s.pending {
		ch <- admin.Response{ID: id, Error: "administrative session ended"}
		delete(s.pending, id)
	}
	s.mu.Unlock()
	s.stdin.Close() // the helper exits on EOF
	done := make(chan struct{})
	go func() { s.cmd.Wait(); close(done) }()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		s.cmd.Process.Kill()
	}
}

func (s *adminSession) call(ctx context.Context, op string, args any) (json.RawMessage, error) {
	raw, err := json.Marshal(args)
	if err != nil {
		return nil, err
	}
	s.inflight.Add(1)
	defer s.inflight.Add(-1)
	if !passiveOp(op, raw) {
		s.lastUse.Store(time.Now().UnixNano())
	}
	id := s.nextID.Add(1)
	ch := make(chan admin.Response, 1)
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return nil, errAdminRequired
	}
	s.pending[id] = ch
	s.mu.Unlock()

	line, _ := json.Marshal(admin.Request{ID: id, Op: op, Args: raw})
	s.writeMu.Lock()
	_, err = s.stdin.Write(append(line, '\n'))
	s.writeMu.Unlock()
	if err != nil {
		return nil, errAdminRequired
	}
	select {
	case r := <-ch:
		if r.Error != "" {
			return nil, httpError{status: http.StatusUnprocessableEntity, msg: r.Error}
		}
		return json.Marshal(r.Data)
	case <-ctx.Done():
		s.mu.Lock()
		delete(s.pending, id)
		s.mu.Unlock()
		if admin.Cancellable[op] {
			line, _ := json.Marshal(admin.Request{Cancel: id})
			s.writeMu.Lock()
			s.stdin.Write(append(line, '\n'))
			s.writeMu.Unlock()
		}
		return nil, ctx.Err()
	case <-time.After(admin.Timeout(op) + time.Minute):
		return nil, errors.New("administrative operation timed out")
	}
}

func (s *adminSession) read(sc *bufio.Scanner) {
	for sc.Scan() {
		var r admin.Response
		if json.Unmarshal(sc.Bytes(), &r) != nil {
			continue
		}
		s.mu.Lock()
		if ch := s.pending[r.ID]; ch != nil {
			ch <- r
			delete(s.pending, r.ID)
		}
		s.mu.Unlock()
	}
	s.shutdown()
}

// unlock starts the helper with sudo, answering its password prompt once.
func startAdmin(password string) (*adminSession, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	var cmd *exec.Cmd
	if os.Geteuid() == 0 {
		cmd = exec.Command(exe, "admin", dataDir())
	} else {
		// -k: always check the password, ignoring cached sudo credentials.
		cmd = exec.Command("sudo", "-k", "-S", "-p", sudoPrompt, "--", exe, "admin", dataDir())
	}
	cmd.Env = []string{"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL=C", "LANG=C"}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		if errors.Is(err, exec.ErrNotFound) {
			return nil, httpError{status: http.StatusNotImplemented, msg: "sudo is not installed on this system", code: "no_sudo"}
		}
		return nil, err
	}

	fail := make(chan error, 1)
	ready := make(chan *bufio.Scanner, 1)
	// never block: the first failure wins, and stderr must keep being
	// drained for the whole life of the helper.
	report := func(err error) {
		select {
		case fail <- err:
		default:
		}
	}

	// stderr: answer the prompt once; a second prompt means a wrong password.
	go func() {
		var buf bytes.Buffer
		prompts := 0
		chunk := make([]byte, 4096)
		for {
			n, err := stderr.Read(chunk)
			if n > 0 {
				buf.Write(chunk[:n])
				text := buf.String()
				if c := strings.Count(text, sudoPrompt); c > prompts {
					prompts = c
					if prompts == 1 {
						io.WriteString(stdin, password+"\n")
					} else {
						report(httpError{status: http.StatusForbidden, msg: "incorrect password", code: "bad_password"})
					}
				}
				low := strings.ToLower(text)
				switch {
				case strings.Contains(low, "not in the sudoers"), strings.Contains(low, "is not allowed to"),
					strings.Contains(low, "may not run sudo"), strings.Contains(low, "not allowed to execute"):
					report(httpError{status: http.StatusForbidden, msg: "your account is not allowed to use sudo", code: "sudo_not_allowed"})
				case strings.Contains(low, "a terminal is required"), strings.Contains(low, "no tty present"):
					report(httpError{status: http.StatusForbidden, msg: "sudo on this system requires a terminal (requiretty)", code: "sudo_requiretty"})
				case strings.Contains(low, "incorrect password attempt"):
					report(httpError{status: http.StatusForbidden, msg: "incorrect password", code: "bad_password"})
				}
				if buf.Len() > 64*1024 {
					buf.Reset()
				}
			}
			if err != nil {
				return
			}
		}
	}()
	// stdout: the helper announces itself once it runs as root.
	go func() {
		sc := bufio.NewScanner(stdout)
		sc.Buffer(make([]byte, 64*1024), 32<<20)
		if sc.Scan() && strings.TrimSpace(sc.Text()) == admin.Ready {
			ready <- sc
			return
		}
		report(httpError{status: http.StatusForbidden, msg: "could not get administrative access", code: "admin_failed"})
	}()

	select {
	case sc := <-ready:
		s := &adminSession{cmd: cmd, stdin: stdin, pending: map[int64]chan admin.Response{}}
		go s.read(sc)
		return s, nil
	case err := <-fail:
		cmd.Process.Kill()
		cmd.Wait()
		return nil, err
	case <-time.After(20 * time.Second):
		cmd.Process.Kill()
		cmd.Wait()
		return nil, errors.New("sudo did not answer in time")
	}
}

// likelySudoer: member of a group that usually grants sudo. Only a hint
// for the UI; sudo itself decides.
func likelySudoer() bool {
	if os.Geteuid() == 0 {
		return true
	}
	u, err := user.Current()
	if err != nil {
		return false
	}
	ids, err := u.GroupIds()
	if err != nil {
		return false
	}
	for _, id := range ids {
		if g, err := user.LookupGroupId(id); err == nil {
			switch g.Name {
			case "sudo", "wheel", "admin":
				return true
			}
		}
	}
	return false
}

func (h *handler) adminStatus(w http.ResponseWriter, r *http.Request) {
	st := map[string]any{
		"unlocked": os.Geteuid() == 0 || h.admin.current() != nil,
		"root":     os.Geteuid() == 0,
		"likely":   likelySudoer(),
	}
	if r.URL.Query().Get("probe") == "1" { // the unlock dialog is opening
		st["nopasswd"] = h.admin.noPassword()
	}
	writeJSON(w, http.StatusOK, st)
}

func (h *handler) adminUnlock(w http.ResponseWriter, r *http.Request) {
	var req struct{ Password string }
	if err := readJSON(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	if strings.ContainsAny(req.Password, "\n\r\x00") || len(req.Password) > 1024 {
		writeErr(w, badRequest("invalid password"))
		return
	}
	a := &h.admin
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.sess != nil && !a.sess.isClosed() {
		writeJSON(w, http.StatusOK, map[string]any{"unlocked": true})
		return
	}
	// small brake on password guessing (sudo logs every failure too)
	cut := time.Now().Add(-5 * time.Minute)
	recent := a.failures[:0]
	for _, t := range a.failures {
		if t.After(cut) {
			recent = append(recent, t)
		}
	}
	a.failures = recent
	if len(recent) >= 3 && time.Since(recent[len(recent)-1]) < time.Minute {
		writeErr(w, httpError{status: http.StatusTooManyRequests, msg: "too many attempts, try again in a minute", code: "too_many_attempts_minute"})
		return
	}
	s, err := startAdmin(req.Password)
	if err != nil {
		var he httpError
		if errors.As(err, &he) && he.msg == "incorrect password" {
			a.failures = append(a.failures, time.Now())
			if req.Password == "" {
				err = httpError{status: http.StatusForbidden, msg: "sudo asks for a password on this account", code: "sudo_needs_password"}
			}
		}
		log.Printf("administrative access refused: %v", err)
		writeErr(w, err)
		return
	}
	s.lastUse.Store(time.Now().UnixNano())
	a.sess = s
	go h.adminIdleLock(s)
	log.Printf("administrative access unlocked")
	writeJSON(w, http.StatusOK, map[string]any{"unlocked": true})
}

func (h *handler) adminLock(w http.ResponseWriter, r *http.Request) {
	h.admin.mu.Lock()
	s := h.admin.sess
	h.admin.sess = nil
	h.admin.mu.Unlock()
	if s != nil {
		s.shutdown()
		log.Printf("administrative access locked")
	}
	writeJSON(w, http.StatusOK, map[string]any{"unlocked": false})
}

// dataDir is the daemon's, where the helper keeps the audit trail.
func dataDir() string {
	if d := os.Getenv("DU_DATA"); filepath.IsAbs(d) {
		return d
	}
	return admin.DefaultDataDir
}

// adminCall runs a privileged operation: in-process when already root,
// otherwise through the sudo helper (errAdminRequired if locked).
func (h *handler) adminCall(ctx context.Context, op string, args any, out any) error {
	var raw json.RawMessage
	var err error
	if os.Geteuid() == 0 {
		b, _ := json.Marshal(args)
		var data any
		data, err = admin.Run(ctx, dataDir(), h.env.User, op, b)
		if err == nil {
			raw, err = json.Marshal(data)
		} else {
			err = httpError{status: http.StatusUnprocessableEntity, msg: err.Error()}
		}
	} else {
		s := h.admin.current()
		if s == nil {
			return errAdminRequired
		}
		raw, err = s.call(ctx, op, args)
	}
	if err != nil || out == nil {
		return err
	}
	return json.Unmarshal(raw, out)
}

// adminIdle: administrative access locks itself after this long without an
// operation the user asked for, like sudo's timestamp, so a session left
// open doesn't keep root at hand for hours.
const adminIdle = 15 * time.Minute

// passiveOp: looking, not doing. Polling a view (the journal, containers,
// open ports) doesn't keep administrative access open; following a running
// job does, so it isn't locked halfway.
func passiveOp(op string, raw json.RawMessage) bool {
	switch op {
	case "ping", "journal", "accounts-shadow", "firewall", "ports", "audit-log", "ssh-logins", "crontabs":
		return true
	case "docker":
		var r struct{ Method string }
		return json.Unmarshal(raw, &r) == nil && r.Method == "GET"
	}
	return false
}

func (h *handler) adminIdleLock(s *adminSession) {
	for range time.Tick(30 * time.Second) {
		if s.isClosed() {
			return
		}
		if s.inflight.Load() > 0 || time.Since(time.Unix(0, s.lastUse.Load())) < adminIdle {
			continue
		}
		h.admin.mu.Lock()
		if h.admin.sess == s {
			h.admin.sess = nil
		}
		h.admin.mu.Unlock()
		s.shutdown()
		log.Printf("administrative access locked after %v of inactivity", adminIdle)
		return
	}
}
