package sysmgr

import (
	"os"
	"strings"
	"testing"
)

func TestFamily(t *testing.T) {
	ps := []Process{{PID: 1}, {PID: 10, PPID: 1}, {PID: 20, PPID: 10}, {PID: 31, PPID: 20}, {PID: 30, PPID: 20}, {PID: 40, PPID: 30}, {PID: 50, PPID: 51}, {PID: 51, PPID: 50}}
	pids := func(ps []Process) (out []int) {
		for _, p := range ps {
			out = append(out, p.PID)
		}
		return
	}
	d, ok := family(ps, 20)
	if !ok || d.Process.PID != 20 {
		t.Fatalf("%+v %v", d, ok)
	}
	if got := pids(d.Parents); len(got) != 2 || got[0] != 1 || got[1] != 10 {
		t.Errorf("parents %v", got)
	}
	if got := pids(d.Children); len(got) != 2 || got[0] != 30 || got[1] != 31 {
		t.Errorf("children %v", got)
	}
	if _, ok := family(ps, 99); ok {
		t.Error("found a process that isn't there")
	}
	if d, _ := family(ps, 50); len(d.Parents) != 1 {
		t.Errorf("a loop: %v", pids(d.Parents))
	}
}

func TestCgroupOwner(t *testing.T) {
	id := strings.Repeat("0123456789abcdef", 4)
	outer := strings.Repeat("f", 64)
	for _, c := range []struct {
		in, unit  string
		user      bool
		container string
	}{
		{"0::/system.slice/nginx.service\n", "nginx.service", false, ""},
		{"0::/system.slice/nginx.service/worker\n", "nginx.service", false, ""},
		{"0::/system.slice/system-getty.slice/getty@tty1.service\n", "getty@tty1.service", false, ""},
		{"0::/user.slice/user-1000.slice/session-3.scope\n", "", false, ""},
		{"0::/user.slice/user-1000.slice/user@1000.service/app.slice/syncthing.service\n", "syncthing.service", true, ""},
		{"0::/user.slice/user-1000.slice/user@1000.service/init.scope\n", "", false, ""},
		{"0::/system.slice/docker-" + id + ".scope\n", "", false, id},
		{"0::/docker/" + id + "\n", "", false, id},
		{"0::/docker/" + outer + "/init.scope\n", "", false, ""},
		{"0::/docker/" + outer + "/system.slice/cron.service\n", "cron.service", false, ""},
		{"0::/docker/" + outer + "/system.slice/docker-" + id + ".scope\n", "", false, id},
		{"12:pids:/other\n1:name=systemd:/system.slice/cron.service\n0::/\n", "cron.service", false, ""},
		{"0::/\n", "", false, ""},
		{"", "", false, ""},
	} {
		unit, user, container := cgroupOwner(c.in)
		if unit != c.unit || user != c.user || container != c.container {
			t.Errorf("%q: %q %v %q", c.in, unit, user, container)
		}
	}
}

func TestDetailsOfThisProcess(t *testing.T) {
	if _, err := os.Stat("/proc/stat"); err != nil {
		t.Skip("no /proc")
	}
	snap, err := NewSampler().Sample()
	if err != nil {
		t.Fatal(err)
	}
	d, ok := DetailsOf(snap.Processes, os.Getpid())
	if !ok || len(d.Parents) == 0 || d.Parents[len(d.Parents)-1].PID != os.Getppid() {
		t.Fatalf("%+v %v", d, ok)
	}
	if exe, _ := os.Executable(); d.Exe != exe || d.Cwd == "" || d.Process.Command == "" {
		t.Errorf("exe %q cwd %q command %q", d.Exe, d.Cwd, d.Process.Command)
	}
}
