//go:build !linux

package worker

import "syscall"

func codeSysProcAttr() *syscall.SysProcAttr { return nil }
