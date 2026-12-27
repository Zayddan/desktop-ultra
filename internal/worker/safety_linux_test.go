package worker

import (
	"io/fs"
	"syscall"
)

func ownerOf(st fs.FileInfo) uint32 { return st.Sys().(*syscall.Stat_t).Uid }
func mkfifo(p string) error         { return syscall.Mkfifo(p, 0o600) }
