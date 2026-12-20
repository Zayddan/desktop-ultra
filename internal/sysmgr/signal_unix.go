//go:build unix

package sysmgr

import (
	"errors"
	"syscall"
)

var signals = map[string]syscall.Signal{
	"TERM": syscall.SIGTERM, "KILL": syscall.SIGKILL, "HUP": syscall.SIGHUP,
	"INT": syscall.SIGINT, "STOP": syscall.SIGSTOP, "CONT": syscall.SIGCONT,
}

func sendSignal(pid int, name string) error {
	err := syscall.Kill(pid, signals[name])
	switch {
	case errors.Is(err, syscall.ESRCH):
		return errors.New("the process no longer exists")
	case errors.Is(err, syscall.EPERM):
		return errors.New("operation not permitted")
	}
	return err
}
