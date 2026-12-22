package worker

import (
	"io"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"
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

func TestWaitsForUser(t *testing.T) {
	for _, c := range []struct {
		name string
		args string
		want bool
	}{
		{"bash", "-bash", true},
		{"bash", "/bin/bash --login", true},
		{"bash", "bash backup.sh", false},
		{"backup.sh", "/bin/bash ./backup.sh", false},
		{"sh", "sh -c make", false},
		{"bash", "-bash -c make", false},
		{"sudo", "sudo apt upgrade", true}, // apt itself counts
		{"apt", "apt upgrade", false},
		{"rsync", "rsync -a a b", false},
		{"vim.basic", "vim notes", true},
		{"tmux: client", "tmux", true},
		{"docker", "docker exec -it web sh", true},
		{"docker", "docker compose pull", false},
	} {
		if got := waitsForUser(c.name, strings.Fields(c.args)); got != c.want {
			t.Errorf("%s (%s): %v, want %v", c.name, c.args, got, c.want)
		}
	}
}

func TestCommandRunning(t *testing.T) {
	p, err := startPTY(Env{Shell: "/bin/sh"}, "/", 80, 24)
	if err != nil {
		t.Skip(err)
	}
	defer p.Close()
	go io.Copy(io.Discard, p)
	wait := func(want bool) {
		t.Helper()
		for end := time.Now().Add(5 * time.Second); p.Busy() != want; time.Sleep(50 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatalf("Busy() is not %v", want)
			}
		}
	}
	wait(false)
	p.Write([]byte("sh -c 'sleep 1; true'\n"))
	wait(true)
	wait(false)
	p.Write([]byte("sleep 30 &\n"))
	wait(true)
}
