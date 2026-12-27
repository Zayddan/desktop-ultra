//go:build unix

package worker

import (
	"io/fs"
	"os"
	"syscall"
)

// keepOwner gives dst the owner st says. Only root can.
func keepOwner(dst string, st fs.FileInfo, whole bool) error {
	s, ok := st.Sys().(*syscall.Stat_t)
	if !whole || !ok || os.Geteuid() != 0 {
		return nil
	}
	return os.Lchown(dst, int(s.Uid), int(s.Gid))
}
