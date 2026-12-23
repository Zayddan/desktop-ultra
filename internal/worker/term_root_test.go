//go:build unix

package worker

import (
	"os"
	"os/exec"
	"syscall"
	"testing"
	"time"
)

// Closing the window must end a shell this process may not signal.
func TestRootPTYHangsUp(t *testing.T) {
	cmd := exec.Command("sleep", "60")
	p, err := rootPTY(80, 24, func(tty string) error {
		f, err := os.OpenFile(tty, os.O_RDWR|syscall.O_NOCTTY, 0)
		if err != nil {
			return err
		}
		defer f.Close()
		cmd.Stdin, cmd.Stdout, cmd.Stderr = f, f, f
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true}
		return cmd.Start()
	})
	if err != nil {
		t.Skip(err)
	}
	read := make(chan struct{})
	go func() { p.Read(make([]byte, 16)); close(read) }()
	time.Sleep(50 * time.Millisecond)
	if err := p.Resize(100, 30); err != nil {
		t.Fatal(err)
	}
	p.Close()
	ended := make(chan struct{})
	go func() { cmd.Wait(); close(ended) }()
	for _, c := range []chan struct{}{read, ended} {
		select {
		case <-c:
		case <-time.After(5 * time.Second):
			cmd.Process.Kill()
			t.Fatal("still running after Close")
		}
	}
}
