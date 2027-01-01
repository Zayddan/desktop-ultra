//go:build linux

package spawn

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"desktop-ultra/internal/auth"
	"desktop-ultra/internal/sysuser"
)

const Supported = true

// PAMService is the PAM service sessions are opened with (set by the daemon).
var PAMService = "desktop-ultra"

// Start launches a session for u, signed in from rhost. "desktop-ultra
// session" runs as root, opens the PAM session, then starts "desktop-ultra
// worker" as u (see SessionMain). The daemon creates the Unix socket itself
// (in a root-only directory) and hands the listening file descriptor down to
// the worker, so only the daemon can ever connect to it.
func Start(u *sysuser.Info, runDir, rhost string) (Worker, error) {
	uid, err := strconv.ParseUint(u.UID, 10, 32)
	if err != nil {
		return nil, fmt.Errorf("bad uid %q", u.UID)
	}
	gid, err := strconv.ParseUint(u.GID, 10, 32)
	if err != nil {
		return nil, fmt.Errorf("bad gid %q", u.GID)
	}
	var groups []string
	for _, g := range u.Groups {
		if _, err := strconv.ParseUint(g, 10, 32); err == nil {
			groups = append(groups, g)
		}
	}

	if err := os.MkdirAll(runDir, 0o700); err != nil {
		return nil, err
	}
	var rnd [12]byte
	if _, err := rand.Read(rnd[:]); err != nil {
		return nil, err
	}
	sock := filepath.Join(runDir, hex.EncodeToString(rnd[:])+".sock")
	ln, err := net.ListenUnix("unix", &net.UnixAddr{Name: sock, Net: "unix"})
	if err != nil {
		return nil, err
	}
	ln.SetUnlinkOnClose(false)
	lnFile, err := ln.File()
	ln.Close() // the dup in lnFile keeps the socket listening
	if err != nil {
		os.Remove(sock)
		return nil, err
	}
	defer lnFile.Close()

	// the session process writes "ok" here once the PAM session is open and
	// the worker started, or why not
	readyR, readyW, err := os.Pipe()
	if err != nil {
		os.Remove(sock)
		return nil, err
	}
	defer readyR.Close()

	dir := u.Home
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		dir = "/"
	}

	// /proc/self/exe is resolved by the kernel without walking the binary's
	// directory, so it works even when the user can't traverse that path.
	cmd := exec.Command("/proc/self/exe", "session")
	cmd.Args[0] = "desktop-ultra" // readable in ps/top instead of /proc/self/exe
	cmd.Dir = dir
	cmd.Env = []string{
		"HOME=" + u.Home,
		"USER=" + u.Name,
		"LOGNAME=" + u.Name,
		"SHELL=" + u.Shell,
		"PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
		"LANG=" + envOr("LANG", "C.UTF-8"),
	}
	cmd.Env = append(cmd.Env, ExtraEnv...)
	cmd.Env = append(cmd.Env,
		sessPAM+"="+PAMService, sessUser+"="+u.Name, sessUID+"="+strconv.FormatUint(uid, 10),
		sessGID+"="+strconv.FormatUint(gid, 10), sessGroups+"="+strings.Join(groups, ","), sessRhost+"="+rhost)
	cmd.ExtraFiles = []*os.File{lnFile, readyW} // fds 3 and 4
	cmd.Stdout = os.Stderr
	cmd.Stderr = os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Pdeathsig: syscall.SIGTERM}
	if err := cmd.Start(); err != nil {
		readyW.Close()
		os.Remove(sock)
		return nil, err
	}
	readyW.Close()
	if err := waitReady(readyR, 30*time.Second); err != nil {
		cmd.Process.Kill()
		cmd.Wait()
		os.Remove(sock)
		return nil, err
	}

	w := &process{cmd: cmd, sock: sock, done: make(chan struct{})}
	w.proxy = &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.Out.URL.Scheme = "http"
			r.Out.URL.Host = "worker"
			r.Out.Host = "worker"
			r.Out.Header.Del("Cookie") // the worker never needs the session cookie
		},
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", sock)
			},
			MaxIdleConns:    8,
			IdleConnTimeout: 90 * time.Second,
		},
		FlushInterval: -1,
		ErrorHandler: func(rw http.ResponseWriter, r *http.Request, err error) {
			log.Printf("worker %s: proxy error: %v", u.Name, err)
			http.Error(rw, `{"error":"session worker unavailable"}`, http.StatusBadGateway)
		},
	}
	go func() {
		err := cmd.Wait()
		os.Remove(sock)
		if err != nil {
			log.Printf("session of %s exited: %v", u.Name, err)
		}
		close(w.done)
	}()
	log.Printf("started session pid %d for %s", cmd.Process.Pid, u.Name)
	return w, nil
}

func waitReady(r *os.File, timeout time.Duration) error {
	r.SetReadDeadline(time.Now().Add(timeout))
	b, err := io.ReadAll(io.LimitReader(r, 4096))
	msg := strings.TrimSpace(string(b))
	switch {
	case msg == "ok":
		return nil
	case msg != "":
		return errors.New(msg)
	case err != nil:
		return fmt.Errorf("the session didn't start: %w", err)
	}
	return errors.New("the session process exited before starting the worker")
}

type process struct {
	cmd   *exec.Cmd
	sock  string
	proxy *httputil.ReverseProxy
	done  chan struct{}
	once  sync.Once
}

func (w *process) ServeHTTP(rw http.ResponseWriter, r *http.Request) { w.proxy.ServeHTTP(rw, r) }
func (w *process) Done() <-chan struct{}                             { return w.done }

func (w *process) Stop() {
	w.once.Do(func() {
		// The session process leads a process group with the worker and its
		// children: signal it all (terminal shells live in their own sessions
		// and get SIGHUP when the worker closes their PTY). The session
		// process waits for the worker, then closes the PAM session.
		_ = syscall.Kill(-w.cmd.Process.Pid, syscall.SIGTERM)
		go func() {
			select {
			case <-w.done:
			case <-time.After(5 * time.Second):
				_ = syscall.Kill(-w.cmd.Process.Pid, syscall.SIGKILL)
			}
		}()
	})
}

func envOr(k, def string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return def
}

// What the daemon tells the session process; not passed on to the worker.
const (
	sessPAM    = "DU_SESSION_PAM"
	sessUser   = "DU_SESSION_USER"
	sessUID    = "DU_SESSION_UID"
	sessGID    = "DU_SESSION_GID"
	sessGroups = "DU_SESSION_GROUPS"
	sessRhost  = "DU_SESSION_RHOST"
)

// SessionMain is "desktop-ultra session", started by the daemon (root) for
// each sign-in. It opens the PAM session here, in a process of its own: PAM
// session modules act on their caller (pam_systemd moves it into a logind
// session, pam_loginuid and pam_limits set its audit uid and limits), and the
// worker started next inherits all of it. When the worker ends, the PAM
// session is closed.
func SessionMain() {
	// started through /proc/self/exe, which ps and Activity would show as "exe"
	os.WriteFile("/proc/self/comm", []byte("desktop-ultra"), 0)
	log.SetPrefix("[session] ")
	log.SetFlags(0)
	ready := os.NewFile(4, "ready")
	// inherited fds are not close-on-exec: without this the worker would hold
	// the pipe open and the daemon would wait for EOF until its timeout
	syscall.CloseOnExec(4)
	fail := func(msg string) {
		if ready != nil {
			io.WriteString(ready, msg)
		}
		log.Print(msg)
		os.Exit(1)
	}
	if os.Geteuid() != 0 {
		fmt.Fprintln(os.Stderr, "desktop-ultra session is started by the Desktop Ultra service")
		os.Exit(2)
	}
	name := os.Getenv(sessUser)
	uid, err1 := strconv.ParseUint(os.Getenv(sessUID), 10, 32)
	gid, err2 := strconv.ParseUint(os.Getenv(sessGID), 10, 32)
	if name == "" || err1 != nil || err2 != nil {
		fail("bad session parameters")
	}
	var groups []uint32
	for _, g := range strings.Split(os.Getenv(sessGroups), ",") {
		if n, err := strconv.ParseUint(g, 10, 32); err == nil {
			groups = append(groups, uint32(n))
		}
	}

	sess, pamEnv, err := auth.OpenSession(os.Getenv(sessPAM), name, os.Getenv(sessRhost))
	if err != nil {
		fail("could not open the PAM session: " + err.Error())
	}

	cmd := exec.Command("/proc/self/exe", "worker")
	cmd.Args[0] = "desktop-ultra"
	cmd.Env = workerEnv(os.Environ(), pamEnv)
	cmd.ExtraFiles = []*os.File{os.NewFile(3, "listener")} // stays fd 3
	cmd.Stdout = os.Stderr
	cmd.Stderr = os.Stderr
	// same process group as this one, so the daemon reaches both at once
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Credential: &syscall.Credential{Uid: uint32(uid), Gid: uint32(gid), Groups: groups},
		Pdeathsig:  syscall.SIGTERM,
	}
	if err := cmd.Start(); err != nil {
		sess.Close()
		fail("could not start the worker: " + err.Error())
	}
	io.WriteString(ready, "ok")
	ready.Close()

	// the daemon signals the whole group: let the worker end, then close
	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	go func() {
		for s := range sig {
			cmd.Process.Signal(s)
		}
	}()
	err = cmd.Wait()
	sess.Close()
	if err != nil {
		os.Exit(1)
	}
}

// workerEnv: what PAM set (XDG_RUNTIME_DIR, pam_env's variables…), then the
// daemon's, which win for the account itself and Desktop Ultra's own.
func workerEnv(own []string, pamEnv map[string]string) []string {
	keep := map[string]string{}
	var order []string
	set := func(k, v string) {
		if _, ok := keep[k]; !ok {
			order = append(order, k)
		}
		keep[k] = v
	}
	for k, v := range pamEnv {
		set(k, v)
	}
	for _, kv := range own {
		k, v, _ := strings.Cut(kv, "=")
		if strings.HasPrefix(k, "DU_SESSION_") {
			continue
		}
		if _, fromPAM := pamEnv[k]; fromPAM && (k == "PATH" || k == "LANG" || strings.HasPrefix(k, "LC_")) {
			continue // the system's choice (/etc/environment, locale) beats our default
		}
		set(k, v)
	}
	out := make([]string, 0, len(order))
	for _, k := range order {
		out = append(out, k+"="+keep[k])
	}
	return out
}
