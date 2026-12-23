//go:build !windows

package worker

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"sync"
	"syscall"
	"time"

	"github.com/creack/pty"
	"golang.org/x/sys/unix"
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
	return startCmd(cmd, cols, rows)
}

func startCmd(cmd *exec.Cmd, cols, rows uint16) (ptySession, error) {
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

// rootTerm is a terminal whose program the administrative helper started, as
// root: this process can't signal it, only hang up by closing the terminal.
type rootTerm struct{ *os.File }

// rootPTY opens a terminal and has start run a program on it, by its path.
func rootPTY(cols, rows uint16, start func(tty string) error) (ptySession, error) {
	m, tty, err := pty.Open()
	if err != nil {
		return nil, err
	}
	defer m.Close()
	defer tty.Close()
	if err := pty.Setsize(m, &pty.Winsize{Cols: cols, Rows: rows}); err != nil {
		return nil, err
	}
	// pty leaves the file in blocking mode, where Close waits for the Read in
	// progress, which waits for the program: it would never be hung up
	fd, err := unix.FcntlInt(m.Fd(), unix.F_DUPFD_CLOEXEC, 0)
	if err != nil {
		return nil, err
	}
	if err := unix.SetNonblock(fd, true); err != nil {
		unix.Close(fd)
		return nil, err
	}
	f := os.NewFile(uintptr(fd), m.Name())
	if err := start(tty.Name()); err != nil {
		f.Close()
		return nil, err
	}
	return rootTerm{f}, nil
}

func (p rootTerm) Resize(cols, rows uint16) error {
	c, err := p.SyscallConn() // Fd() would make it blocking again
	if err != nil {
		return err
	}
	var serr error
	err = c.Control(func(fd uintptr) {
		serr = unix.IoctlSetWinsize(int(fd), unix.TIOCSWINSZ, &unix.Winsize{Col: cols, Row: rows})
	})
	return errors.Join(err, serr)
}

func (p rootTerm) Dir() string { return "" }
func (p rootTerm) Root() bool  { return true }
func (p rootTerm) Busy() bool  { return false }
