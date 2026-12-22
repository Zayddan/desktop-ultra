package sysmgr

import (
	"encoding/json"
	"testing"
)

func TestValidUnit(t *testing.T) {
	ok := []string{"nginx.service", "getty@tty1.service", "systemd-journald.service", "dbus.socket", "multi-user.target", "a:b_c.timer"}
	bad := []string{"", "nginx", "-x.service", "--now.service", "a b.service", "../etc.service", "a;b.service", "x.servicex"}
	for _, n := range ok {
		if !ValidUnit(n) {
			t.Errorf("ValidUnit(%q) = false, want true", n)
		}
	}
	for _, n := range bad {
		if ValidUnit(n) {
			t.Errorf("ValidUnit(%q) = true, want false", n)
		}
	}
}

func TestOwnJob(t *testing.T) {
	for unit, want := range map[string]bool{
		"desktop-ultra-compose-shop.service":     true,
		"desktop-ultra-packages.service":         true,
		"desktop-ultra-update.service":           true,
		"desktop-ultra-apply-1766400000.service": true,
		"desktop-ultra.service":                  false,
		"desktop-ultra-dev.service":              false,
		"nginx.service":                          false,
	} {
		if got := ownJob(unit); got != want {
			t.Errorf("ownJob(%q) = %v", unit, got)
		}
	}
}

func TestValidSince(t *testing.T) {
	for _, s := range []string{"", "today", "yesterday", "-1h", "-30min", "-2d", "2026-01-02 03:04:05"} {
		if !validSince(s) {
			t.Errorf("validSince(%q) = false", s)
		}
	}
	for _, s := range []string{"--foo", "-1h;rm", "now --output=x", "-AAAAAAAAAAAAAAAA", "tomorrow"} {
		if validSince(s) {
			t.Errorf("validSince(%q) = true", s)
		}
	}
}

func TestDecodeEntry(t *testing.T) {
	line := `{"__CURSOR":"s=1;i=2","__REALTIME_TIMESTAMP":"1700000000123456","PRIORITY":"3","_SYSTEMD_UNIT":"x.service","SYSLOG_IDENTIFIER":"x","_PID":"42","MESSAGE":[104,105,255]}`
	e, ok := decodeEntry([]byte(line))
	if !ok {
		t.Fatal("not decoded")
	}
	if e.Time != 1700000000123 || e.Priority != 3 || e.Unit != "x.service" || e.Ident != "x" || e.PID != "42" {
		t.Errorf("bad fields: %+v", e)
	}
	if e.Message != "hi\uFFFD" {
		t.Errorf("binary message = %q", e.Message)
	}
	if _, ok := decodeEntry([]byte(`{"MESSAGE":"no cursor"}`)); ok {
		t.Error("entry without cursor accepted")
	}
	if s := str(json.RawMessage(`["first","second"]`)); s != "first" {
		t.Errorf("repeated field = %q", s)
	}
}

func TestSignalRefusals(t *testing.T) {
	if Signal(1, "TERM") == nil || Signal(0, "TERM") == nil || Signal(-5, "KILL") == nil {
		t.Error("pid <= 1 must be refused")
	}
	if Signal(99999999, "SEGV") == nil {
		t.Error("unknown signal must be refused")
	}
}

func TestUpgradableLine(t *testing.T) {
	m := upgradableRe.FindStringSubmatch("libc6/stable-security,stable 2.36-9+deb12u4 amd64 [upgradable from: 2.36-9+deb12u3]")
	if m == nil || m[1] != "libc6" || m[2] != "stable-security,stable" || m[3] != "2.36-9+deb12u4" || m[4] != "amd64" || m[5] != "2.36-9+deb12u3" {
		t.Fatalf("parsed %q", m)
	}
	for _, bad := range []string{"-y", "--force", "a b", "../x", ""} {
		if ValidPackage(bad) {
			t.Errorf("%q accepted", bad)
		}
	}
	for _, ok := range []string{"libc6", "g++-12", "libstdc++6:amd64", "python3.11"} {
		if !ValidPackage(ok) {
			t.Errorf("%q refused", ok)
		}
	}
	if parseSystemdTime("Sat 2026-12-19 13:40:12 UTC") == 0 || parseSystemdTime("n/a") != 0 {
		t.Error("systemd time")
	}
}
