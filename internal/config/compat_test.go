package config

import (
	"os"
	"path/filepath"
	"testing"
)

// The files here were written by the versions named: every 1.x must read them.
func TestOldSettings(t *testing.T) {
	want := Settings{Listen: "127.0.0.1:9443", PublicURL: "https://du.example.com", BehindProxy: true, TrustedProxies: "docker, 10.0.0.1", IdleTimeout: 60, AllowRoot: true, NoSignInLinks: true, AppCatalog: "none"}
	v011 := want
	v011.PasswordSignIn = "never"
	v011.TLSCert, v011.TLSKey = "/etc/ssl/du.pem", "/etc/ssl/du.key"
	for name, c := range map[string]struct {
		file string
		want Settings
	}{
		"0.1.0": {`{
  "listen": "127.0.0.1:9443",
  "publicUrl": "https://du.example.com",
  "behindProxy": true,
  "trustedProxies": "docker, 10.0.0.1",
  "idleTimeoutMinutes": 60,
  "allowRoot": true,
  "noSignInLinks": true,
  "appCatalog": "none"
}
`, want},
		"0.1.1": {`{
  "listen": "127.0.0.1:9443",
  "publicUrl": "https://du.example.com",
  "behindProxy": true,
  "trustedProxies": "docker, 10.0.0.1",
  "tlsCert": "/etc/ssl/du.pem",
  "tlsKey": "/etc/ssl/du.key",
  "idleTimeoutMinutes": 60,
  "allowRoot": true,
  "noSignInLinks": true,
  "passwordSignIn": "never",
  "appCatalog": "none"
}
`, v011},
		"never changed": {"{}\n", Settings{}},
	} {
		path := filepath.Join(t.TempDir(), "config.json")
		if err := os.WriteFile(path, []byte(c.file), 0o644); err != nil {
			t.Fatal(err)
		}
		s, err := Load(path)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if s != c.want {
			t.Errorf("%s: read %+v, want %+v", name, s, c.want)
		}
		if err := s.Validate(); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}
