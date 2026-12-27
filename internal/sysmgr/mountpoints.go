package sysmgr

import (
	"path/filepath"
	"strings"
)

// MountUnder is a drive or a share mounted on p or somewhere in it, "" when
// there is none.
func MountUnder(p string) string {
	if dir, err := filepath.EvalSymlinks(filepath.Dir(p)); err == nil {
		p = filepath.Join(dir, filepath.Base(p))
	}
	return mountUnder(mountPoints(), p)
}

func mountUnder(mounts map[string]bool, p string) string {
	for m := range mounts {
		if m == p || strings.HasPrefix(m, p+"/") {
			return m
		}
	}
	return ""
}
