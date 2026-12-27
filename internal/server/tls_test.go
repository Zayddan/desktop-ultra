package server

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestCertificateReload(t *testing.T) {
	cert, key := filepath.Join(t.TempDir(), "cert.pem"), filepath.Join(t.TempDir(), "key.pem")
	put := func(from, name, to string, at time.Time) {
		b, err := os.ReadFile(filepath.Join(from, "tls", name))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(to, b, 0o600); err != nil {
			t.Fatal(err)
		}
		os.Chtimes(to, at, at)
	}
	first, second := t.TempDir(), t.TempDir()
	for _, d := range []string{first, second} {
		if _, err := loadOrCreateCert(Config{DataDir: d}); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now()
	put(first, "cert.pem", cert, now)
	put(first, "key.pem", key, now)
	c := &certFiles{certFile: cert, keyFile: key}
	serial := func() string {
		got, err := c.get(nil)
		if err != nil || got == nil {
			t.Fatal(got, err)
		}
		return got.Leaf.SerialNumber.String()
	}
	old := serial()

	put(second, "cert.pem", cert, now.Add(time.Minute))
	if serial() != old {
		t.Fatal("a certificate without its key replaced the one in use")
	}
	put(second, "key.pem", key, now.Add(time.Minute))
	if serial() == old {
		t.Fatal("the renewed certificate isn't used")
	}
	os.Remove(cert)
	if serial() == old {
		t.Fatal("went back to the old certificate")
	}
}
