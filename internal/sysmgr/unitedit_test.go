package sysmgr

import (
	"slices"
	"testing"
)

func TestUnitProblems(t *testing.T) {
	out := `/tmp/x/app.service:3: Unknown key 'Foo' in section [Service], ignoring.
/usr/lib/systemd/system/other.service:9: Unknown key 'Bar' in section [Unit], ignoring.
other.service: Command /no is not executable: No such file or directory
app.service: Command /no/such is not executable: No such file or directory
Unit app.service has a bad unit file setting.
/tmp/x/app.service.d/override.conf:3: Unknown section 'Servce'. Ignoring.
`
	want := []string{
		"app.service:3: Unknown key 'Foo' in section [Service], ignoring.",
		"app.service: Command /no/such is not executable: No such file or directory",
		"app.service.d/override.conf:3: Unknown section 'Servce'. Ignoring.",
	}
	if got := unitProblems(out, "/tmp/x", "app.service"); !slices.Equal(got, want) {
		t.Errorf("got %q", got)
	}
}

func TestUnitEdit(t *testing.T) {
	for name, ok := range map[string]bool{
		"my-app.service": true, "a_b.2.service": true, "my-app": false, "../x.service": false, "a/b.service": false,
		"-x.service": false, "foo@.service": false, "desktop-ultra.service": false, "x.timer": false, "a b.service": false,
	} {
		if err := (UnitEdit{New: true, Name: name, Text: "[Service]"}).Validate(); (err == nil) != ok {
			t.Errorf("%s: %v", name, err)
		}
	}
	for _, c := range []struct{ name, fragment, load, want string }{
		{"cron.service", "/usr/lib/systemd/system/cron.service", "loaded", "override"},
		{"getty@tty1.service", "/usr/lib/systemd/system/getty@.service", "loaded", "override"},
		{"desktop-ultra.service", "/etc/systemd/system/desktop-ultra.service", "loaded", "override"},
		{"x.service", "/etc/systemd/system/x.service", "masked", ""},
		{"x.service", "/run/systemd/transient/x.service", "loaded", ""},
		{"desktop-ultra-task-a.service", "/etc/systemd/system/desktop-ultra-task-a.service", "loaded", ""},
		{"x.socket", "/usr/lib/systemd/system/x.socket", "loaded", ""},
	} {
		if got := unitEditing(c.name, c.fragment, c.load); got != c.want {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
	}
}
