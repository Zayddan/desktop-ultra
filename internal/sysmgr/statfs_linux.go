package sysmgr

import "syscall"

func statfs(f *Filesystem) {
	var s syscall.Statfs_t
	if syscall.Statfs(f.Mount, &s) != nil {
		return
	}
	bs := uint64(s.Bsize)
	f.Size = s.Blocks * bs
	f.Avail = s.Bavail * bs
	f.Used = (s.Blocks - s.Bfree) * bs
	f.Inodes = s.Files
	f.InodesFree = s.Ffree
}
