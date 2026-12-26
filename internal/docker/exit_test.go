package docker

import "testing"

func TestMayHaveFailed(t *testing.T) {
	for status, want := range map[string]bool{
		"Exited (0) 2 hours ago": false, "Exited (143) 1 second ago": false, "Up 2 hours": false, "Created": false,
		"Exited (137) 3 days ago": true, "Exited (1) 3 days ago": true,
	} {
		if got := MayHaveFailed(status); got != want {
			t.Errorf("%q: %v", status, got)
		}
	}
}

func TestExitFailed(t *testing.T) {
	for _, c := range []struct {
		name   string
		code   int
		oom    bool
		err    string
		policy string
		want   bool
	}{
		{"stopped, slow", 137, false, "", "no", false},
		{"stopped, error code, would have restarted", 1, false, "", "unless-stopped", false},
		{"crashed", 1, false, "", "no", true},
		{"gave up", 1, false, "", "on-failure", true},
		{"out of memory", 137, true, "", "no", true},
		{"couldn't start", 128, false, "port is already allocated", "always", true},
	} {
		var e Exit
		e.State.ExitCode, e.State.OOMKilled, e.State.Error = c.code, c.oom, c.err
		e.HostConfig.RestartPolicy.Name = c.policy
		if got := e.Failed(); got != c.want {
			t.Errorf("%s: %v", c.name, got)
		}
	}
}
