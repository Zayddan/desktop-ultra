package server

import (
	"errors"
	"path/filepath"
	"time"

	"desktop-ultra/internal/config"
	"desktop-ultra/internal/sysuser"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestIsPortProxy(t *testing.T) {
	for p, want := range map[string]bool{
		"/code/proxy/4000/":        true,
		"/code/proxy/4000":         true,
		"/code/absproxy/4000/x.js": true,
		"/code/PROXY/4000/":        true,
		"/code/x/../proxy/4000/":   true,
		"/code//proxy/4000/":       true,
		"/code/":                   false,
		"/code/static/proxy.js":    false,
		"/code/proxyless":          false,
		"/api/fs/read":             false,
	} {
		if got := isPortProxy(p); got != want {
			t.Errorf("isPortProxy(%q) = %v, want %v", p, got, want)
		}
	}
}

func TestPortProxySandboxed(t *testing.T) {
	s := &server{}
	h := s.securityHeaders(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/code/proxy/4000/", nil))
	if csp := w.Header().Get("Content-Security-Policy"); !strings.HasPrefix(csp, "sandbox ") || strings.Contains(csp, "allow-same-origin") {
		t.Fatalf("port proxy CSP = %q", csp)
	}
}

func TestCodeResourceSandboxed(t *testing.T) {
	s := &server{}
	h := s.securityHeaders(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	for p, want := range map[string]bool{
		"/code/vscode-remote-resource?path=/tmp/x.html":              true,
		"/code/stable-abc/VSCODE-REMOTE-RESOURCE?path=/tmp/x.html":   true,
		"/code/x/../vscode-remote-resource/tmp/x.html":               true,
		"/code/stable-abc/static/out/vs/code/browser/workbench.html": false,
	} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", p, nil))
		if got := w.Header().Get("Content-Security-Policy") == "sandbox"; got != want {
			t.Errorf("%s: sandboxed = %v, want %v", p, got, want)
		}
	}
}

func TestMainCSPConnect(t *testing.T) {
	s := &server{}
	h := s.securityHeaders(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "/", nil)
	r.Host = "desk.example.com:8443"
	h.ServeHTTP(w, r)
	csp := w.Header().Get("Content-Security-Policy")
	if !strings.Contains(csp, "connect-src 'self' wss://desk.example.com:8443 ws://desk.example.com:8443;") {
		t.Fatalf("CSP = %q", csp)
	}
	if strings.Contains(w.Header().Get("Strict-Transport-Security"), "max-age") {
		t.Fatal("HSTS with the self-signed certificate")
	}
	if got := wsSources("evil.com; script-src *"); got != "" {
		t.Fatalf("odd Host kept: %q", got)
	}
}

func TestHSTSWithRealCertificate(t *testing.T) {
	s := &server{cfg: Config{TLSCert: "/etc/ssl/desk.pem"}}
	h := s.securityHeaders(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/", nil))
	if w.Header().Get("Strict-Transport-Security") == "" {
		t.Fatal("no HSTS with a real certificate")
	}
}

func TestLocalHostOnly(t *testing.T) {
	h := localHostOnly(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	for host, want := range map[string]int{
		"localhost:8443":     200,
		"127.0.0.1:8443":     200,
		"[::1]:8443":         200,
		"app.localhost:5173": 200,
		"evil.example.com":   403,
		"127.0.0.1.evil.com": 403,
		"localhost.evil.com": 403,
	} {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/api/login", nil)
		r.Host = host
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Errorf("Host %s: %d, want %d", host, w.Code, want)
		}
	}
}

type fakeWorker struct {
	http.Handler
	done    chan struct{}
	stopped bool
}

func (f *fakeWorker) Done() <-chan struct{} { return f.done }
func (f *fakeWorker) Stop()                 { f.stopped = true }

func TestSessionsRecheck(t *testing.T) {
	s := &sessions{byID: map[string]*session{}, idle: time.Hour}
	alice, bob := &fakeWorker{done: make(chan struct{})}, &fakeWorker{done: make(chan struct{})}
	a := s.add(&sysuser.Info{Name: "alice", UID: "1000"}, alice)
	s.add(&sysuser.Info{Name: "bob", UID: "1001"}, bob)
	s.setCheck(func(u *sysuser.Info) error {
		if u.Name == "alice" {
			return errors.New("account expired")
		}
		return nil
	})

	now := time.Now()
	s.sweep(now.Add(time.Minute))
	if alice.stopped {
		t.Fatal("checked before the recheck interval")
	}
	s.sweep(now.Add(recheck + time.Minute))
	if !alice.stopped || s.get(a.id) != nil {
		t.Fatal("a disabled account's session is still open")
	}
	if bob.stopped {
		t.Fatal("bob's session ended")
	}
	s.sweep(now.Add(maxAge + time.Minute))
	if !bob.stopped {
		t.Fatal("a session older than maxAge is still open")
	}
}

func TestSettingsConfirmWithoutAuthor(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	if err := config.Apply(path, config.Settings{Listen: ":9000"}, ""); err != nil {
		t.Fatal(err)
	}
	s := &server{cfg: Config{ConfigPath: path}, sessions: &sessions{byID: map[string]*session{}, idle: time.Hour}}
	confirm := func(u *sysuser.Info) int {
		sess := s.sessions.add(u, &fakeWorker{done: make(chan struct{})})
		r := httptest.NewRequest("POST", "/api/du/settings/confirm", nil)
		r.SetPathValue("action", "confirm")
		r.Header.Set(csrfHeader, "1")
		r.AddCookie(&http.Cookie{Name: cookieName, Value: sess.id})
		w := httptest.NewRecorder()
		s.settingsConfirm(w, r)
		return w.Code
	}
	if code := confirm(&sysuser.Info{Name: "bob", UID: "1001"}); code != http.StatusForbidden {
		t.Fatalf("another account confirmed a change made as root: %d", code)
	}
	if code := confirm(&sysuser.Info{Name: "root", UID: "0"}); code != http.StatusNoContent {
		t.Fatalf("root could not confirm: %d", code)
	}
}
