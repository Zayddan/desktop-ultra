package selfupdate

import "testing"

func TestNewer(t *testing.T) {
	cases := []struct {
		a, b string
		want bool
	}{
		{"0.2.0", "0.1.0", true},
		{"0.1.0", "0.2.0", false},
		{"1.0.0", "0.9.9", true},
		{"0.10.0", "0.9.0", true},
		{"1.0.0", "1.0.0-rc.1", true},
		{"1.0.0-rc.1", "1.0.0", false},
		{"1.0.0-rc.2", "1.0.0-rc.1", true},
		{"1.0.0", "1.0.0", false},
	}
	for _, c := range cases {
		if got := Newer(c.a, c.b); got != c.want {
			t.Errorf("Newer(%q, %q) = %v", c.a, c.b, got)
		}
	}
}

func TestVersions(t *testing.T) {
	for _, v := range []string{"0.1.0", "1.20.3", "1.0.0-rc.1"} {
		if !ValidVersion(v) {
			t.Errorf("%q refused", v)
		}
	}
	for _, v := range []string{"", "v1.0.0", "1.0", "1.0.0;rm", "../1.0.0"} {
		if ValidVersion(v) {
			t.Errorf("%q accepted", v)
		}
	}
	for _, v := range []string{"dev", "0.1.0-dev", ""} {
		if !IsDev(v) {
			t.Errorf("%q not dev", v)
		}
	}
}

func TestPackageCommand(t *testing.T) {
	for _, c := range []struct{ current, version, verb string }{
		{"0.9.0", "0.9.1", "install"},
		{"0.9.1", "0.9.1", "reinstall"},
		{"0.9.1", "0.9.0", "downgrade"},
	} {
		if got := packageCommand("rpm", "/tmp/x.rpm", c.current, c.version); got[0] != "dnf" || got[1] != c.verb || got[3] != "/tmp/x.rpm" {
			t.Errorf("%s to %s: %v", c.current, c.version, got)
		}
	}
}
