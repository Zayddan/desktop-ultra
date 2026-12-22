package worker

import (
	"os"
	"os/exec"
	"syscall"
	"testing"
)

func TestRootInSession(t *testing.T) {
	cmd := exec.Command("sleep", "30")
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		t.Skip(err)
	}
	defer cmd.Process.Kill()
	if got, want := rootInSession(cmd.Process.Pid), os.Geteuid() == 0; got != want {
		t.Fatalf("rootInSession = %v, running as root: %v", got, want)
	}
	if rootInSession(1 << 30) {
		t.Fatal("no such session")
	}
}
