//go:build linux

package sandbox

import (
	"encoding/binary"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"syscall"
	"unsafe"
)

const (
	sysLandlockCreateRuleset = 444
	sysLandlockAddRule       = 445
	sysLandlockRestrictSelf  = 446

	landlockCreateRulesetVersion = 1
	landlockRulePathBeneath      = 1

	fsExecute    = 1 << 0
	fsWriteFile  = 1 << 1
	fsReadFile   = 1 << 2
	fsReadDir    = 1 << 3
	fsRemoveDir  = 1 << 4
	fsRemoveFile = 1 << 5
	fsMakeChar   = 1 << 6
	fsMakeDir    = 1 << 7
	fsMakeReg    = 1 << 8
	fsMakeSock   = 1 << 9
	fsMakeFifo   = 1 << 10
	fsMakeBlock  = 1 << 11
	fsMakeSym    = 1 << 12
	fsRefer      = 1 << 13 // ABI 2
	fsTruncate   = 1 << 14 // ABI 3
	fsIoctlDev   = 1 << 15 // ABI 5

	netBindTCP    = 1 << 0 // ABI 4
	netConnectTCP = 1 << 1

	scopeAbstractUnix = 1 << 0 // ABI 6
	scopeSignal       = 1 << 1

	oPath = 0x200000 // O_PATH, the same on amd64 and arm64

	prSetNoNewPrivs = 38
	prSetSeccomp    = 22
	seccompModeFilt = 2
)

// fileRights are those Landlock accepts on a file (not a folder).
const fileRights = fsExecute | fsWriteFile | fsReadFile | fsTruncate | fsIoctlDev

func landlockABI() int {
	v, _, e := syscall.Syscall(sysLandlockCreateRuleset, 0, 0, landlockCreateRulesetVersion)
	if e != 0 {
		return 0
	}
	return int(v)
}

// Check says what this kernel can enforce.
func Check() Support {
	return Support{Files: landlockABI() >= 1, Connect: seccompArch() != nil}
}

// Main is `desktop-ultra sandbox`: lock this process in, then become the command.
func Main(args []string) {
	spec, command, ok := parse(args)
	if !ok {
		fmt.Fprintln(os.Stderr, "usage: desktop-ultra sandbox [--ro dir]... [--rw dir]... -- command [args...]")
		os.Exit(2)
	}
	path, err := exec.LookPath(command[0])
	if err != nil {
		fail(err)
	}
	runtime.LockOSThread()
	if _, _, e := syscall.RawSyscall(syscall.SYS_PRCTL, prSetNoNewPrivs, 1, 0); e != 0 {
		fail(fmt.Errorf("no_new_privs: %w", e))
	}
	if err := restrictFiles(spec); err != nil {
		fail(err)
	}
	if err := restrictSockets(spec.Network); err != nil {
		fail(err)
	}
	fail(syscall.Exec(path, command, os.Environ()))
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, "desktop-ultra sandbox:", err)
	os.Exit(126)
}

// restrictFiles allows the system folders read-only and spec's folders,
// nothing else. Without Landlock (Linux before 5.13, or turned off) files
// stay open: Check tells the interface so.
func restrictFiles(spec Spec) error {
	abi := landlockABI()
	if abi < 1 {
		return nil
	}
	handled := uint64(fsExecute | fsWriteFile | fsReadFile | fsReadDir | fsRemoveDir | fsRemoveFile |
		fsMakeChar | fsMakeDir | fsMakeReg | fsMakeSock | fsMakeFifo | fsMakeBlock | fsMakeSym)
	if abi >= 2 {
		handled |= fsRefer
	}
	if abi >= 3 {
		handled |= fsTruncate
	}
	if abi >= 5 {
		handled |= fsIoctlDev
	}
	attr := make([]byte, 24)
	binary.LittleEndian.PutUint64(attr[0:], handled)
	size := 8
	if abi >= 4 {
		net := uint64(netBindTCP | netConnectTCP)
		if spec.Network {
			net = netBindTCP
		}
		binary.LittleEndian.PutUint64(attr[8:], net)
		size = 16
	}
	if abi >= 6 {
		binary.LittleEndian.PutUint64(attr[16:], scopeAbstractUnix|scopeSignal)
		size = 24
	}
	rfd, _, e := syscall.Syscall(sysLandlockCreateRuleset, uintptr(unsafe.Pointer(&attr[0])), uintptr(size), 0)
	if e != 0 {
		return fmt.Errorf("landlock: %w", e)
	}
	defer syscall.Close(int(rfd))

	ro := uint64(fsExecute|fsReadFile|fsReadDir) & handled
	rw := handled &^ (fsMakeChar | fsMakeBlock)
	add := func(dir string, rights uint64) error {
		fd, err := syscall.Open(dir, oPath|syscall.O_CLOEXEC, 0)
		if err != nil {
			if os.IsNotExist(err) {
				return nil
			}
			return fmt.Errorf("%s: %w", dir, err)
		}
		defer syscall.Close(fd)
		var st syscall.Stat_t
		if err := syscall.Fstat(fd, &st); err != nil {
			return err
		}
		if st.Mode&syscall.S_IFMT != syscall.S_IFDIR {
			rights &= fileRights
		}
		rule := make([]byte, 12) // struct landlock_path_beneath_attr, packed
		binary.LittleEndian.PutUint64(rule[0:], rights)
		binary.LittleEndian.PutUint32(rule[8:], uint32(fd))
		if _, _, e := syscall.Syscall6(sysLandlockAddRule, rfd, landlockRulePathBeneath, uintptr(unsafe.Pointer(&rule[0])), 0, 0, 0); e != 0 {
			return fmt.Errorf("landlock %s: %w", dir, e)
		}
		return nil
	}
	for _, d := range systemDirs {
		if err := add(d, ro); err != nil {
			return err
		}
	}
	for _, f := range []string{"/dev/null", "/dev/zero", "/dev/full", "/dev/tty"} {
		if err := add(f, (ro|fsWriteFile|fsTruncate|fsIoctlDev)&handled); err != nil {
			return err
		}
	}
	for _, d := range spec.ReadOnly {
		if err := add(d, ro); err != nil {
			return err
		}
	}
	for _, d := range spec.ReadWrite {
		if err := add(d, rw); err != nil {
			return err
		}
	}
	if _, _, e := syscall.Syscall(sysLandlockRestrictSelf, rfd, 0, 0); e != 0 {
		return fmt.Errorf("landlock: %w", e)
	}
	return nil
}

type arch struct {
	audit                    uint32
	socket, connect, ioUring uint32
	x32                      bool // syscalls at 0x40000000 and above are another ABI
}

func seccompArch() *arch {
	switch runtime.GOARCH {
	case "amd64":
		return &arch{audit: 0xC000003E, socket: 41, connect: 42, ioUring: 425, x32: true}
	case "arm64":
		return &arch{audit: 0xC00000B7, socket: 198, connect: 203, ioUring: 425}
	}
	return nil
}

type sockFilter struct {
	code uint16
	jt   uint8
	jf   uint8
	k    uint32
}

// restrictSockets refuses io_uring (it could do what is refused here) and
// syscalls of another ABI (they would get around the numbers). Without
// network, it refuses connect() (Unix sockets included: Docker's, the session
// bus) and sockets other than Unix and netlink ones: the program can still
// listen on its own socket. With network, it refuses Unix sockets instead:
// seccomp can't see where connect() goes.
func restrictSockets(network bool) error {
	a := seccompArch()
	if a == nil {
		return nil
	}
	const (
		ldAbs = 0x20
		jeq   = 0x15
		jge   = 0x35
		ret   = 0x06
		allow = 0x7fff0000
		errno = 0x00050000
		kill  = 0x80000000
	)
	x32 := uint32(0x40000000)
	if !a.x32 {
		x32 = 0xffffffff
	}
	connect := a.connect
	families := []uint32{syscall.AF_UNIX, syscall.AF_NETLINK, syscall.AF_NETLINK}
	if network {
		connect = 0xffffffff
		families = []uint32{syscall.AF_INET, syscall.AF_INET6, syscall.AF_NETLINK}
	}
	f := []sockFilter{
		{ldAbs, 0, 0, 4}, // arch
		{jeq, 1, 0, a.audit},
		{ret, 0, 0, kill},
		{ldAbs, 0, 0, 0}, // syscall number
		{jge, 0, 1, x32},
		{ret, 0, 0, kill},
		{jeq, 0, 1, connect},
		{ret, 0, 0, errno | uint32(syscall.EACCES)},
		{jeq, 0, 1, a.ioUring},
		{ret, 0, 0, errno | uint32(syscall.EPERM)},
		{jeq, 0, 5, a.socket},
		{ldAbs, 0, 0, 16}, // first argument: the address family
		{jeq, 3, 0, families[0]},
		{jeq, 2, 0, families[1]},
		{jeq, 1, 0, families[2]},
		{ret, 0, 0, errno | uint32(syscall.EACCES)},
		{ret, 0, 0, allow},
	}
	prog := struct {
		len    uint16
		filter *sockFilter
	}{uint16(len(f)), &f[0]}
	if _, _, e := syscall.RawSyscall(syscall.SYS_PRCTL, prSetSeccomp, seccompModeFilt, uintptr(unsafe.Pointer(&prog))); e != 0 {
		return fmt.Errorf("seccomp: %w", e)
	}
	return nil
}
