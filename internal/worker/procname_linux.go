//go:build linux

package worker

import (
	"syscall"
	"unsafe"
)

// setProcName names the process "desktop-ultra" in ps/top: workers are
// started through /proc/self/exe, so the kernel would show "exe".
func setProcName() {
	name := append([]byte("desktop-ultra"), 0)
	const prSetName = 15 // PR_SET_NAME
	syscall.RawSyscall(syscall.SYS_PRCTL, prSetName, uintptr(unsafe.Pointer(&name[0])), 0)
}
