package worker

import "syscall"

// code-server dies with the worker (end of session).
func codeSysProcAttr() *syscall.SysProcAttr {
	return &syscall.SysProcAttr{Pdeathsig: syscall.SIGTERM}
}
