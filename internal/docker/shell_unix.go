//go:build unix

package docker

import (
	"errors"
	"os"
	"regexp"
	"syscall"
)

var ptsRe = regexp.MustCompile(`^/dev/pts/[0-9]{1,9}$`)

// StartShell runs ShellCmd as root on a terminal the worker opened. It must
// belong to owner: nobody else's terminal gets a root shell.
func StartShell(name, tty string, owner uint32) error {
	if !ptsRe.MatchString(tty) {
		return errors.New("not a terminal")
	}
	f, err := os.OpenFile(tty, os.O_RDWR|syscall.O_NOCTTY|syscall.O_NOFOLLOW, 0)
	if err != nil {
		return err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return err
	}
	if s, ok := st.Sys().(*syscall.Stat_t); !ok || s.Uid != owner {
		return errors.New("this terminal belongs to another account")
	}
	cmd := ShellCmd(name)
	cmd.Env = append(os.Environ(), "TERM=xterm-256color")
	cmd.Stdin, cmd.Stdout, cmd.Stderr = f, f, f
	// closing the terminal hangs up the shell, even once this process is gone
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true, Setctty: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	go cmd.Wait()
	return nil
}
