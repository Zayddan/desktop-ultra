package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestValidate(t *testing.T) {
	good := []Settings{
		{},
		{Listen: ":8443"},
		{Listen: "127.0.0.1:9000", BehindProxy: true, PublicURL: "https://d.example.com", TrustedProxies: "docker"},
		{Listen: "[::1]:8443", IdleTimeout: 30},
		{TLSCert: "/etc/c.pem", TLSKey: "/etc/k.pem"},
	}
	for _, s := range good {
		if err := s.Validate(); err != nil {
			t.Errorf("%+v: %v", s, err)
		}
	}
	bad := []Settings{
		{Listen: "8443"},
		{Listen: "example.com:8443"},
		{Listen: ":70000"},
		{PublicURL: "https://d.example.com/path"},
		{PublicURL: "ftp://d.example.com"},
		{BehindProxy: true, TrustedProxies: "docker"},
		{BehindProxy: true, PublicURL: "https://d.example.com"},
		{TrustedProxies: "not-an-ip"},
		{TLSCert: "/etc/c.pem"},
		{TLSCert: "c.pem", TLSKey: "k.pem"},
		{IdleTimeout: 2},
	}
	for _, s := range bad {
		if s.Validate() == nil {
			t.Errorf("%+v: accepted", s)
		}
	}
}

func TestApplyConfirmRevert(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")

	// first change, no file yet: reverting goes back to an empty file
	if err := Apply(path, Settings{Listen: ":9000"}, "ada"); err != nil {
		t.Fatal(err)
	}
	if !Pending(path) || PendingBy(path) != "ada" {
		t.Fatal("change not pending")
	}
	if err := Revert(path); err != nil {
		t.Fatal(err)
	}
	if s, _ := Load(path); s.Listen != "" || Pending(path) {
		t.Fatalf("after revert: %+v pending=%v", s, Pending(path))
	}

	// confirmed change sticks
	Apply(path, Settings{Listen: ":9000"}, "ada")
	if err := Confirm(path); err != nil {
		t.Fatal(err)
	}
	if s, _ := Load(path); s.Listen != ":9000" || Pending(path) {
		t.Fatalf("after confirm: %+v", s)
	}
	if _, err := os.Stat(path + ".prev"); err == nil {
		t.Fatal(".prev left behind")
	}

	// two changes in a row: revert goes back to the last confirmed one
	Apply(path, Settings{Listen: ":9001"}, "ada")
	Apply(path, Settings{Listen: ":9002"}, "ada")
	Revert(path)
	if s, _ := Load(path); s.Listen != ":9000" {
		t.Fatalf("revert after two changes: %+v", s)
	}

	// invalid settings are not written
	if Apply(path, Settings{Listen: "nope"}, "ada") == nil || Pending(path) {
		t.Fatal("invalid settings applied")
	}
}

// a change that can't be marked as pending would never come back by itself
func TestApplyMarksFirst(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.json")
	os.WriteFile(path, []byte(`{"listen":":8443"}`), 0o644)
	os.MkdirAll(filepath.Join(path+".pending", "x"), 0o755) // can't be replaced by a file
	if Apply(path, Settings{Listen: ":9000"}, "ada") == nil {
		t.Fatal("applied without its mark")
	}
	if s, _ := Load(path); s.Listen != ":8443" {
		t.Fatalf("settings changed to %q", s.Listen)
	}
}
