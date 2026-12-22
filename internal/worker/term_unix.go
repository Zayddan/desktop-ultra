//go:build !windows

package worker

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/creack/pty"
)

type unixPTY struct {
	*os.File
	cmd  *exec.Cmd
	once sync.Once
	done chan struct{}
}

func startPTY(env Env, dir string, cols, rows uint16) (ptySession, error) {
	shell := env.Shell
	if shell == "" {
		shell = "/bin/sh"
	}
	cmd := exec.Command(shell)
	cmd.Args = []string{"-" + filepath.Base(shell)} // login shell, like sshd
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "TERM=xterm-256color", "COLORTERM=truecolor")
	f, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: cols, Rows: rows})
	if err != nil {
		return nil, err
	}
	p := &unixPTY{File: f, cmd: cmd, done: make(chan struct{})}
	go func() { cmd.Wait(); close(p.done) }()
	return p, nil
}

func (p *unixPTY) Resize(cols, rows uint16) error {
	return pty.Setsize(p.File, &pty.Winsize{Cols: cols, Rows: rows})
}

// Dir is the shell's current folder ("" where /proc is missing).
func (p *unixPTY) Dir() string {
	d, _ := os.Readlink("/proc/" + strconv.Itoa(p.cmd.Process.Pid) + "/cwd")
	return d
}

func (p *unixPTY) Root() bool { return rootInSession(p.cmd.Process.Pid) }
func (p *unixPTY) Busy() bool { return commandRunning(p.cmd.Process.Pid) }

func (p *unixPTY) Close() error {
	p.once.Do(func() {
		// The shell leads its own session: hang up the whole group.
		pgid := p.cmd.Process.Pid
		_ = syscall.Kill(-pgid, syscall.SIGHUP)
		p.File.Close()
		select {
		case <-p.done:
		case <-time.After(3 * time.Second):
			_ = syscall.Kill(-pgid, syscall.SIGKILL)
		}
	})
	return nil
}
