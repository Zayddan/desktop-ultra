package worker

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"

	"desktop-ultra/internal/docker"
)

// Terminal protocol over WebSocket:
//   - binary frames, both ways: raw terminal bytes
//   - text frames, client → server: JSON control, {"type":"resize","cols":N,"rows":N}
//     or {"type":"close"} (the window was closed: end the shell)
//   - text frames, server → client: {"type":"dir","dir":"/path"} when the
//     shell changes folder; {"type":"replay"} before the output of a shell
//     connected again
//
// A shell outlives its WebSocket: the browser names it with ?key=, and
// connecting again with that key (after a reload) gets the same shell back,
// with what it printed meanwhile. One connection at a time: a new one takes
// over and the old one is closed with the reason "elsewhere".

var upgrader = websocket.Upgrader{
	ReadBufferSize:  32 << 10,
	WriteBufferSize: 32 << 10,
	// The daemon checks Origin before proxying; the worker socket is only
	// reachable by the daemon.
	CheckOrigin: func(*http.Request) bool { return true },
}

// ptySession is the platform-specific part (see term_unix.go).
type ptySession interface {
	io.ReadWriter
	Resize(cols, rows uint16) error
	Dir() string
	// Root: something in the shell runs as root (sudo -s...)
	Root() bool
	// Busy: a command is running, rather than a prompt waiting
	Busy() bool
	Close() error // hang up and reap the shell
}

const (
	// replayed on reconnect: enough to redraw the screen and recent output
	termReplay = 256 << 10
	// a shell nobody reconnected to; past it, a command still running is
	// left to finish
	termDetachedTTL = 12 * time.Hour
	// ... and one running something as root: long enough for a reload, not
	// for a closed tab
	termRootGrace = 2 * time.Minute
)

var termKeyRe = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

type termConn struct {
	ws       *websocket.Conn
	wmu      sync.Mutex // gorilla allows one concurrent writer
	replaced atomic.Bool
}

func (c *termConn) write(mt int, data []byte) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	limit := 30 * time.Second
	if c.replaced.Load() {
		limit = time.Second
	}
	c.ws.SetWriteDeadline(time.Now().Add(limit))
	return c.ws.WriteMessage(mt, data)
}

func (c *termConn) end(reason string) {
	c.write(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, reason))
	c.ws.Close()
}

type termSession struct {
	key string
	p   ptySession

	live     atomic.Pointer[termConn] // conn, to read without mu
	mu       sync.Mutex               // held while the browser is written to
	out      []byte
	conn     *termConn
	detached time.Time
	exited   bool
}

type terminals struct {
	mu    sync.Mutex
	byKey map[string]*termSession
}

func newTerminals() *terminals {
	t := &terminals{byKey: map[string]*termSession{}}
	go t.reap()
	return t
}

func (t *terminals) get(key string) *termSession {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.byKey[key]
}

func (t *terminals) start(key string, p ptySession) *termSession {
	if key == "" {
		var b [18]byte
		rand.Read(b[:])
		key = base64.RawURLEncoding.EncodeToString(b[:])
	}
	s := &termSession{key: key, p: p, detached: time.Now()}
	t.mu.Lock()
	if old := t.byKey[key]; old != nil {
		defer old.kill()
	}
	t.byKey[key] = s
	t.mu.Unlock()
	go t.pump(s)
	return s
}

// pump copies the shell's output to the connected browser, keeping the last
// part for the next one. It ends with the shell.
func (t *terminals) pump(s *termSession) {
	buf := make([]byte, 32<<10)
	for {
		n, err := s.p.Read(buf)
		if n > 0 {
			s.mu.Lock()
			s.out = appendCapped(s.out, buf[:n], termReplay)
			if s.conn != nil && s.conn.write(websocket.BinaryMessage, buf[:n]) != nil {
				s.conn.ws.Close()
			}
			s.mu.Unlock()
		}
		if err != nil {
			break
		}
	}
	s.mu.Lock()
	s.exited = true
	c := s.conn
	s.conn = nil
	s.mu.Unlock()
	if c != nil {
		c.end("exit")
	}
	t.forget(s)
	s.p.Close()
}

func (t *terminals) forget(s *termSession) {
	t.mu.Lock()
	if t.byKey[s.key] == s {
		delete(t.byKey, s.key)
	}
	t.mu.Unlock()
}

func (t *terminals) end(s *termSession) {
	t.forget(s)
	s.kill()
}

func (s *termSession) kill() { s.p.Close() }

// attach makes c the session's connection, sending what the shell printed so
// far first. False when the shell has ended.
func (s *termSession) attach(c *termConn) bool {
	// the old browser may be gone with output on its way: don't wait for it
	if old := s.live.Load(); old != nil {
		old.replaced.Store(true)
		old.ws.NetConn().SetWriteDeadline(time.Now().Add(time.Second))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.exited {
		return false
	}
	if old := s.conn; old != nil {
		go old.end("elsewhere")
	}
	s.conn = c
	s.live.Store(c)
	if len(s.out) > 0 {
		c.write(websocket.TextMessage, []byte(`{"type":"replay"}`))
		c.write(websocket.BinaryMessage, s.out)
	}
	return true
}

func (s *termSession) detach(c *termConn) {
	s.mu.Lock()
	if s.conn == c {
		s.conn = nil
		s.detached = time.Now()
	}
	s.mu.Unlock()
}

func (t *terminals) reap() {
	for range time.Tick(30 * time.Second) {
		t.sweep(time.Now())
	}
}

func (t *terminals) sweep(now time.Time) {
	t.mu.Lock()
	var alone []*termSession
	expired := map[*termSession]bool{}
	for _, s := range t.byKey {
		if !s.mu.TryLock() {
			continue // in use
		}
		if away := now.Sub(s.detached); s.conn == nil && away > termRootGrace {
			alone = append(alone, s)
			expired[s] = away > termDetachedTTL
		}
		s.mu.Unlock()
	}
	t.mu.Unlock()
	// outside the lock: it reads /proc
	for _, s := range alone {
		if (expired[s] || s.p.Root()) && !s.p.Busy() {
			t.end(s)
		}
	}
}

func (t *terminals) count() int {
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(t.byKey)
}

// park: POST /internal/park, from the daemon only: the sign-in expired.
// What the user unlocked is locked again; the shells stay, and the daemon
// keeps this worker for as long as there are some.
func (h *handler) park(w http.ResponseWriter, r *http.Request) {
	h.closeAdmin()
	h.code.stop()
	h.apps.close()
	writeJSON(w, http.StatusOK, map[string]int{"shells": h.terms.count()})
}

func (t *terminals) closeAll() {
	t.mu.Lock()
	all := t.byKey
	t.byKey = map[string]*termSession{}
	t.mu.Unlock()
	for _, s := range all {
		s.kill()
	}
}

// appendCapped appends data and keeps the last max bytes, cut at a line
// start so the replay doesn't begin inside an escape sequence.
func appendCapped(buf, data []byte, max int) []byte {
	buf = append(buf, data...)
	if len(buf) <= max {
		return buf
	}
	cut := len(buf) - max
	if i := bytes.IndexByte(buf[cut:], '\n'); i >= 0 {
		cut += i + 1
	}
	return append([]byte(nil), buf[cut:]...)
}

func (h *handler) term(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	cols := parseDim(q.Get("cols"), 80)
	rows := parseDim(q.Get("rows"), 24)
	key := q.Get("key")
	if key != "" && !termKeyRe.MatchString(key) {
		writeErr(w, badRequest("bad terminal key"))
		return
	}
	container := q.Get("container")
	if container != "" && !docker.ValidContainerName(container) {
		writeErr(w, badRequest("invalid container"))
		return
	}
	dir := h.env.Home
	if st, err := os.Stat(dir); err != nil || !st.IsDir() {
		dir = "/"
	}
	if c := q.Get("cwd"); c != "" {
		if st, err := os.Stat(c); err == nil && st.IsDir() {
			dir = c
		}
	}

	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return // Upgrade already replied
	}
	defer ws.Close()
	c := &termConn{ws: ws}

	s := h.terms.get(key)
	if s != nil && s.attach(c) {
		// a size change makes full-screen programs redraw
		s.p.Resize(cols, max(rows-1, 2))
		s.p.Resize(cols, rows)
	} else {
		var p ptySession
		if container != "" {
			p, err = h.containerShell(r.Context(), container, cols, rows)
		} else {
			p, err = startPTY(h.env, dir, cols, rows)
		}
		if err != nil {
			// "exit", or the page would keep connecting again
			defer c.end("exit")
			var he httpError
			if errors.As(err, &he) && he.code == errAdminRequired.code {
				return // a window reopened after its shell ended
			}
			c.write(websocket.BinaryMessage, []byte("\r\n\x1b[31mCould not start the shell: "+err.Error()+"\x1b[0m\r\n"))
			return
		}
		s = h.terms.start(key, p)
		s.attach(c)
	}
	defer s.detach(c)

	ws.SetReadDeadline(time.Now().Add(90 * time.Second))
	ws.SetPongHandler(func(string) error {
		ws.SetReadDeadline(time.Now().Add(90 * time.Second))
		return nil
	})
	stop := make(chan struct{})
	defer close(stop)
	go func() {
		ping := time.NewTicker(30 * time.Second)
		defer ping.Stop()
		look := time.NewTicker(2 * time.Second)
		defer look.Stop()
		last := ""
		for {
			select {
			case <-stop:
				return
			case <-ping.C:
				if c.write(websocket.PingMessage, nil) != nil {
					return
				}
			case <-look.C:
				if d := s.p.Dir(); d != "" && d != last {
					last = d
					msg, _ := json.Marshal(map[string]string{"type": "dir", "dir": d})
					if c.write(websocket.TextMessage, msg) != nil {
						return
					}
				}
			}
		}
	}()

	// browser → PTY
	for {
		mt, data, err := ws.ReadMessage()
		if err != nil {
			return
		}
		ws.SetReadDeadline(time.Now().Add(90 * time.Second))
		switch mt {
		case websocket.BinaryMessage:
			if _, err := s.p.Write(data); err != nil {
				return
			}
		case websocket.TextMessage:
			var msg struct {
				Type       string
				Cols, Rows int
			}
			if json.Unmarshal(data, &msg) != nil {
				continue
			}
			switch msg.Type {
			case "resize":
				s.p.Resize(clampDim(msg.Cols), clampDim(msg.Rows))
			case "close":
				h.terms.end(s)
				return
			}
		}
	}
}

// containerShell opens a shell in a container, as root through the
// administrative helper when this account can't use Docker itself.
func (h *handler) containerShell(ctx context.Context, name string, cols, rows uint16) (ptySession, error) {
	var p ptySession
	var err error
	if h.directDocker(ctx) {
		p, err = startCmd(docker.ShellCmd(name), cols, rows)
	} else {
		p, err = rootPTY(cols, rows, func(tty string) error {
			return h.adminCall(ctx, "container-shell", map[string]string{"id": name, "tty": tty}, nil)
		})
	}
	if err != nil {
		return nil, err
	}
	return &containerPTY{ptySession: p}, nil
}

type containerPTY struct {
	ptySession
	once sync.Once
}

// Close types Ctrl+C and Ctrl+D first: Docker leaves the shell running in
// the container when only its client goes away.
func (p *containerPTY) Close() error {
	p.once.Do(func() {
		if _, err := p.Write([]byte("\x03")); err == nil {
			time.Sleep(100 * time.Millisecond)
			p.Write([]byte("\x04"))
			time.Sleep(200 * time.Millisecond)
		}
		p.ptySession.Close()
	})
	return nil
}

func parseDim(s string, def uint16) uint16 {
	n, err := strconv.Atoi(s)
	if err != nil {
		return def
	}
	return clampDim(n)
}

func clampDim(n int) uint16 {
	return uint16(max(2, min(n, 1000)))
}
