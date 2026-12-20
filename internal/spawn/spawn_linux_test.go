//go:build linux

package spawn

import (
	"slices"
	"testing"
)

func TestWorkerEnv(t *testing.T) {
	own := []string{
		"HOME=/home/alice", "USER=alice", "PATH=/usr/bin", "LANG=C.UTF-8",
		"DU_SESSION_UID=1000", "DU_SESSION_PAM=desktop-ultra",
	}
	pam := map[string]string{
		"PATH":            "/usr/local/bin:/usr/bin",
		"LANG":            "fr_FR.UTF-8",
		"HOME":            "/tmp/evil",
		"XDG_RUNTIME_DIR": "/run/user/1000",
	}
	env := workerEnv(own, pam)
	get := func(k string) (string, int) {
		v, n := "", 0
		for _, kv := range env {
			if len(kv) > len(k) && kv[:len(k)+1] == k+"=" {
				v, n = kv[len(k)+1:], n+1
			}
		}
		return v, n
	}
	for k, want := range map[string]string{
		"PATH":            "/usr/local/bin:/usr/bin",
		"LANG":            "fr_FR.UTF-8",
		"HOME":            "/home/alice",
		"USER":            "alice",
		"XDG_RUNTIME_DIR": "/run/user/1000",
	} {
		if v, n := get(k); v != want || n != 1 {
			t.Errorf("%s = %q (%d times), want %q once", k, v, n, want)
		}
	}
	if slices.ContainsFunc(env, func(kv string) bool { return len(kv) > 11 && kv[:11] == "DU_SESSION_" }) {
		t.Errorf("session parameters leaked to the worker: %v", env)
	}
}
