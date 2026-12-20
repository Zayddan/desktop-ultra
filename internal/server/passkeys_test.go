package server

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestPasskeyOrigin(t *testing.T) {
	cases := []struct {
		public, host, origin string
		wantRP, wantErr      string
	}{
		{"", "desktop.example.com:8443", "https://desktop.example.com:8443", "desktop.example.com", ""},
		{"", "localhost:5173", "http://localhost:5173", "localhost", ""},
		{"", "desktop.example.com", "https://evil.example.net", "", "bad origin"},
		{"", "desktop.example.com", "http://desktop.example.com", "", "HTTPS"},
		{"", "192.168.1.10:8443", "https://192.168.1.10:8443", "", "domain name"},
		{"", "[::1]:8443", "https://[::1]:8443", "", "domain name"},
		{"", "desktop.example.com", "", "", "Origin"},
		{"", "desktop.example.com", "null", "", "Origin"},
		// behind a reverse proxy: -public-url decides, not the Host header
		{"https://desktop.example.com", "127.0.0.1:8443", "https://desktop.example.com", "desktop.example.com", ""},
		{"https://desktop.example.com/", "127.0.0.1:8443", "https://other.example.com", "", "open Desktop Ultra there"},
	}
	for _, c := range cases {
		s := &server{cfg: Config{PublicURL: c.public}}
		r := httptest.NewRequest("POST", "/api/login/passkey/begin", nil)
		r.Host = c.host
		if c.origin != "" {
			r.Header.Set("Origin", c.origin)
		}
		_, rp, err := s.passkeyOrigin(r)
		if c.wantErr != "" {
			if err == nil || !strings.Contains(err.Error(), c.wantErr) {
				t.Errorf("%s from %s: error %v, want %q", c.origin, c.host, err, c.wantErr)
			}
			continue
		}
		if err != nil || rp != c.wantRP {
			t.Errorf("%s from %s: rp %q err %v, want %q", c.origin, c.host, rp, err, c.wantRP)
		}
	}
}

func TestCleanName(t *testing.T) {
	if got := cleanName("  \x00Bit\nwarden "); got != "Bitwarden" {
		t.Errorf("got %q", got)
	}
	if got := cleanName(""); got != "Passkey" {
		t.Errorf("empty: got %q", got)
	}
	if got := cleanName(strings.Repeat("é", 100)); len([]rune(got)) != passkeyNameMax {
		t.Errorf("not truncated: %d runes", len([]rune(got)))
	}
}
