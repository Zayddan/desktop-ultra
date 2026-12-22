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
	done    chan struct{}
	stopped bool
	shells  int
}

func (f *fakeWorker) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/internal/park" {
		writeJSON(w, map[string]int{"shells": f.shells})
		return
	}
	<-r.Context().Done()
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

func TestExpiredSessionKeepsTerminals(t *testing.T) {
	s := &sessions{byID: map[string]*session{}, idle: time.Hour}
	alice := &sysuser.Info{Name: "alice", UID: "1000", Groups: []string{"1000", "27"}}
	w := &fakeWorker{done: make(chan struct{}), shells: 1}
	sess := s.add(alice, w)
	open := make(chan struct{})
	go func() {
		sess.serve(httptest.NewRecorder(), httptest.NewRequest("GET", "/api/term", nil))
		close(open)
	}()

	now := time.Now()
	s.sweep(now.Add(maxAge + time.Minute))
	if s.get(sess.id) != nil {
		t.Fatal("the sign-in is still valid")
	}
	select {
	case <-open:
	case <-time.After(3 * time.Second):
		t.Fatal("a connection of the expired sign-in is still open")
	}
	if w.stopped {
		t.Fatal("its terminals were killed")
	}

	if s.takeParked(&sysuser.Info{Name: "bob", UID: "1001", Groups: alice.Groups}) != nil {
		t.Fatal("given to another account")
	}
	if s.takeParked(&sysuser.Info{Name: "alice", UID: "1000", Groups: []string{"1000"}}) != nil {
		t.Fatal("given back with groups the account no longer has")
	}
	if s.takeParked(&sysuser.Info{Name: "alice", UID: "1000", Groups: []string{"27", "1000"}}) != w {
		t.Fatal("not given back at the next sign-in")
	}
	if s.takeParked(alice) != nil {
		t.Fatal("given twice")
	}

	s.expire(s.add(alice, w).id)
	w.shells = 0
	s.sweep(now)
	if !w.stopped || len(s.parked) != 0 {
		t.Fatal("kept without terminals")
	}

	w2 := &fakeWorker{done: make(chan struct{}), shells: 1}
	s.expire(s.add(alice, w2).id)
	s.setCheck(func(*sysuser.Info) error { return errors.New("account disabled") })
	s.sweep(now.Add(recheck + time.Minute))
	if !w2.stopped {
		t.Fatal("a disabled account keeps its terminals")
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
