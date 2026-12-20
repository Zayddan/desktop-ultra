//go:build !linux

package sysmgr

func statfs(f *Filesystem) {}
