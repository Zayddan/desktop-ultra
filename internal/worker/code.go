package worker

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// Code: code-server (VS Code in the browser), one per session, started on
// demand as the session's user. It listens on a Unix socket in a private
// directory and is reached only through this worker under /code/, so the
// desktop session is its authentication (it runs with --auth none).
//
// code-server is not bundled: it is found on the system, or installed by
// the user in ~/.local (see the Code app).

type codeServer struct {
	home string

	mu      sync.Mutex
	cmd     *exec.Cmd
	dir     string
	sock    string
	done    chan struct{}
	out     *tailBuffer
	lastErr string
	proxy   *httputil.ReverseProxy

	infoMu sync.Mutex
	info   map[string]codeInfo // by binary path
}

type codeInfo struct {
	mtime   time.Time
	version string
	help    string
}

// tailBuffer keeps the last bytes written (code-server's output, for errors).
type tailBuffer struct {
	mu  sync.Mutex
	buf []byte
	max int // 8 KB when 0
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	t.buf = append(t.buf, p...)
	max := t.max
	if max == 0 {
		max = 8192
	}
	if len(t.buf) > max {
		t.buf = t.buf[len(t.buf)-max:]
	}
	t.mu.Unlock()
	return len(p), nil
}

func (t *tailBuffer) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return strings.TrimSpace(string(t.buf))
}

func newCodeServer(home string) *codeServer {
	return &codeServer{home: home, info: map[string]codeInfo{}}
}

// find looks for code-server: PATH, the per-user standalone install, the
// system packages.
func (c *codeServer) find() string {
	if p, err := exec.LookPath("code-server"); err == nil {
		return p
	}
	cands := []string{filepath.Join(c.home, ".local/bin/code-server")}
	if m, _ := filepath.Glob(filepath.Join(c.home, ".local/lib/code-server-*/bin/code-server")); len(m) > 0 {
		sort.Strings(m)
		cands = append(cands, m[len(m)-1])
	}
	cands = append(cands, "/usr/lib/code-server/bin/code-server", "/usr/local/lib/code-server/bin/code-server", "/opt/code-server/bin/code-server")
	for _, p := range cands {
		if st, err := os.Stat(p); err == nil && !st.IsDir() && st.Mode()&0o111 != 0 {
			return p
		}
	}
	return ""
}

// describe runs --version and --help once per binary (they start Node).
func (c *codeServer) describe(bin string) codeInfo {
	st, err := os.Stat(bin)
	if err != nil {
		return codeInfo{}
	}
	c.infoMu.Lock()
	defer c.infoMu.Unlock()
	if i, ok := c.info[bin]; ok && i.mtime.Equal(st.ModTime()) {
		return i
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	i := codeInfo{mtime: st.ModTime()}
	if out, err := exec.CommandContext(ctx, bin, "--version").Output(); err == nil {
		// "4.96.2 a1b2c3 with Code 1.96.2"
		i.version = strings.TrimSpace(strings.SplitN(string(out), "\n", 2)[0])
	}
	if out, err := exec.CommandContext(ctx, bin, "--help").Output(); err == nil {
		i.help = string(out)
	}
	if i.version != "" { // not while an installation is still unpacking
		c.info[bin] = i
	}
	return i
}

func (c *codeServer) running() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.runningLocked()
}

func (c *codeServer) runningLocked() bool {
	if c.cmd == nil {
		return false
	}
	select {
	case <-c.done:
		return false
	default:
		return true
	}
}

func (c *codeServer) start(ctx context.Context) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	// running: maybe still starting, for a page that was closed meanwhile
	if !c.runningLocked() {
		if err := c.launchLocked(); err != nil {
			return err
		}
	}
	sock, done, out := c.sock, c.done, c.out
	deadline := time.Now().Add(60 * time.Second)
	for {
		if conn, err := net.DialTimeout("unix", sock, time.Second); err == nil {
			conn.Close()
			return nil
		}
		select {
		case <-done:
			c.lastErr = lastLines(out.String(), 6)
			return fmt.Errorf("code-server stopped while starting: %s", c.lastErr)
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(200 * time.Millisecond):
		}
		if time.Now().After(deadline) {
			c.stopLocked()
			return errors.New("code-server did not start within a minute")
		}
	}
}

func (c *codeServer) launchLocked() error {
	c.cleanupLocked()
	bin := c.find()
	if bin == "" {
		return errCodeMissing
	}
	info := c.describe(bin)

	dir, err := os.MkdirTemp("", "desktop-ultra-code-") // 0700
	if err != nil {
		return err
	}
	sock := filepath.Join(dir, "code.sock")
	args := []string{"--socket", sock, "--auth", "none", "--disable-telemetry", "--disable-update-check"}
	for _, opt := range []string{"--socket-mode=600", "--disable-getting-started-override", "--abs-proxy-base-path=/code"} {
		name, _, _ := strings.Cut(opt, "=")
		if strings.Contains(info.help, name+" ") {
			args = append(args, opt)
		}
	}
	cmd := exec.Command(bin, args...)
	cmd.Dir = c.home
	cmd.Env = codeEnv()
	out := &tailBuffer{}
	cmd.Stdout, cmd.Stderr = out, out
	cmd.SysProcAttr = codeSysProcAttr()
	cmd.WaitDelay = waitDelay
	if err := cmd.Start(); err != nil {
		os.RemoveAll(dir)
		return fmt.Errorf("could not start code-server: %w", err)
	}
	done := make(chan struct{})
	go func() { cmd.Wait(); close(done) }()
	c.cmd, c.dir, c.sock, c.done, c.out, c.lastErr = cmd, dir, sock, done, out, ""
	c.proxy = newCodeProxy(sock)
	return nil
}

// waitDelay: a program can leave children that keep its output open, and
// Wait would wait for them.
const waitDelay = 5 * time.Second

var errCodeMissing = errors.New("code-server is not installed")

func codeEnv() []string {
	var env []string
	for _, e := range os.Environ() {
		// a password set in the environment would turn its own login on
		if strings.HasPrefix(e, "PASSWORD=") || strings.HasPrefix(e, "HASHED_PASSWORD=") || strings.HasPrefix(e, "DU_") {
			continue
		}
		env = append(env, e)
	}
	return env
}

func lastLines(s string, n int) string {
	l := strings.Split(s, "\n")
	if len(l) > n {
		l = l[len(l)-n:]
	}
	return strings.Join(l, "\n")
}

func (c *codeServer) stop() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.stopLocked()
}

func (c *codeServer) stopLocked() {
	if c.runningLocked() {
		c.cmd.Process.Signal(os.Interrupt)
		select {
		case <-c.done:
		case <-time.After(5 * time.Second):
			c.cmd.Process.Kill()
			<-c.done
		}
	}
	c.cleanupLocked()
}

func (c *codeServer) cleanupLocked() {
	if c.dir != "" {
		os.RemoveAll(c.dir)
	}
	c.cmd, c.dir, c.sock, c.proxy = nil, "", "", nil
}

func newCodeProxy(sock string) *httputil.ReverseProxy {
	return &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.Out.URL.Scheme = "http"
			r.Out.URL.Host = "code"
			r.Out.Host = "code"
			r.Out.URL.Path = "/" + strings.TrimPrefix(strings.TrimPrefix(r.In.URL.Path, "/code"), "/")
			r.Out.URL.RawPath = ""
			// the daemon already checked the origin of WebSockets; the
			// Host it sees differs from the browser's, so don't let
			// code-server compare them
			r.Out.Header.Del("Origin")
		},
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var d net.Dialer
				return d.DialContext(ctx, "unix", sock)
			},
			MaxIdleConns: 20,
		},
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			http.Error(w, "Code is not running: reopen the Code window.", http.StatusBadGateway)
		},
	}
}

func (h *handler) codeStatus(w http.ResponseWriter, r *http.Request) {
	bin := h.code.find()
	var version string
	if bin != "" {
		version = h.code.describe(bin).version
	}
	// a binary that can't tell its version is broken or still unpacking
	out := map[string]any{"installed": version != "", "running": h.code.running()}
	if bin != "" {
		out["path"] = bin
		out["version"] = version
	}
	h.code.mu.Lock()
	if h.code.lastErr != "" {
		out["error"] = h.code.lastErr
	}
	h.code.mu.Unlock()
	writeJSON(w, http.StatusOK, out)
}

func (h *handler) codeStart(w http.ResponseWriter, r *http.Request) {
	if err := h.code.start(r.Context()); err != nil {
		if errors.Is(err, errCodeMissing) {
			writeErr(w, badRequest(err.Error()))
			return
		}
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) codeStop(w http.ResponseWriter, r *http.Request) {
	h.code.stop()
	w.WriteHeader(http.StatusNoContent)
}

// codeProxy serves /code/… from code-server, starting it if needed (after
// the worker restarted, an open Code window reloads into a fresh one).
func (h *handler) codeProxy(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/code" {
		http.Redirect(w, r, "/code/"+queryString(r), http.StatusFound)
		return
	}
	if !h.code.running() {
		if err := h.code.start(r.Context()); err != nil {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.WriteHeader(http.StatusBadGateway)
			fmt.Fprintf(w, "Code could not start: %v\n", err)
			return
		}
	}
	h.code.mu.Lock()
	p := h.code.proxy
	h.code.mu.Unlock()
	if p == nil {
		http.Error(w, "Code is not running", http.StatusBadGateway)
		return
	}
	p.ServeHTTP(w, r)
}

func queryString(r *http.Request) string {
	if r.URL.RawQuery == "" {
		return ""
	}
	return "?" + r.URL.RawQuery
}
