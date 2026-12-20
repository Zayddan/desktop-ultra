package server

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func proxyServer(t *testing.T, trusted string) *server {
	t.Helper()
	p, err := ParseTrustedProxies(trusted)
	if err != nil {
		t.Fatal(err)
	}
	return &server{cfg: Config{BehindProxy: true, NoTLS: true, PublicURL: "https://desktop.example.com", TrustedProxies: p}}
}

func TestParseTrustedProxies(t *testing.T) {
	p, err := ParseTrustedProxies(" 127.0.0.1, ::1 ,docker,10.1.2.3/8")
	if err != nil || len(p) != 4 || p[2].String() != "172.16.0.0/12" || p[3].String() != "10.0.0.0/8" {
		t.Fatalf("got %v, %v", p, err)
	}
	for _, bad := range []string{"nope", "1.2.3.4/40", "300.1.1.1"} {
		if _, err := ParseTrustedProxies(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestClientIP(t *testing.T) {
	s := proxyServer(t, "127.0.0.1,docker")
	cases := []struct{ remote, xff, want string }{
		{"127.0.0.1:5000", "203.0.113.9", "203.0.113.9"},
		// the client prepends a fake address: the proxy appends the real one
		{"172.18.0.5:5000", "1.1.1.1, 203.0.113.9", "203.0.113.9"},
		// Docker shows the client as its gateway: still never the forged one
		{"172.18.0.5:5000", "6.6.6.6, 172.17.0.1", "172.17.0.1"},
		{"172.18.0.5:5000", "6.6.6.6", "6.6.6.6"}, // proxy that overwrites: its value
		// an untrusted peer's header is ignored
		{"198.51.100.7:5000", "1.1.1.1", "198.51.100.7"},
		// garbage: the proxy's own address
		{"127.0.0.1:5000", "not-an-ip", "127.0.0.1"},
		{"127.0.0.1:5000", "6.6.6.6, not-an-ip", "127.0.0.1"},
		{"[::ffff:127.0.0.1]:5000", "203.0.113.9", "203.0.113.9"},
		{"127.0.0.1:5000", "", "127.0.0.1"},
	}
	for _, c := range cases {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = c.remote
		if c.xff != "" {
			r.Header.Set("X-Forwarded-For", c.xff)
		}
		if got := s.clientIP(r); got != c.want {
			t.Errorf("%s + %q: got %s, want %s", c.remote, c.xff, got, c.want)
		}
	}
	// without -behind-proxy the header is never read
	direct := &server{}
	r := httptest.NewRequest("GET", "/", nil)
	r.RemoteAddr = "198.51.100.7:5000"
	r.Header.Set("X-Forwarded-For", "1.1.1.1")
	if got := direct.clientIP(r); got != "198.51.100.7" {
		t.Errorf("direct: got %s", got)
	}
}

func TestProxyGate(t *testing.T) {
	s := proxyServer(t, "127.0.0.1")
	h := s.proxyGate(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	for remote, want := range map[string]int{"127.0.0.1:1": 200, "172.17.0.2:1": 403, "203.0.113.9:1": 403} {
		r := httptest.NewRequest("GET", "/", nil)
		r.RemoteAddr = remote
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Errorf("%s: %d, want %d", remote, w.Code, want)
		}
	}
	if !s.secureCookie() {
		t.Error("cookie must stay Secure behind an HTTPS proxy")
	}
}

func TestSameOrigin(t *testing.T) {
	s := proxyServer(t, "127.0.0.1")
	cases := []struct {
		host, origin string
		want         bool
	}{
		{"desktop.example.com", "https://desktop.example.com", true},
		{"host.docker.internal:8443", "https://desktop.example.com", true}, // proxy did not pass Host on
		{"host.docker.internal:8443", "https://evil.example.net", false},
		{"host.docker.internal:8443", "http://desktop.example.com", false},
		{"desktop.example.com", "", true},
	}
	for _, c := range cases {
		r := httptest.NewRequest("GET", "/api/term", nil)
		r.Host = c.host
		if c.origin != "" {
			r.Header.Set("Origin", c.origin)
		}
		if got := s.sameOrigin(r); got != c.want {
			t.Errorf("%s from %q: %v", c.host, c.origin, got)
		}
	}
}
