//go:build unix

package sysmgr

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
)

// DeleteTrashed deletes items of a Trash folder as root. The folder's owner
// controls the path to it, which could lead elsewhere by the time it is
// used: it is opened once, checked, and nothing outside of it is touched.
func DeleteTrashed(dir string, owner uint32, names []string) error {
	root, err := os.OpenRoot(dir)
	if err != nil {
		return err
	}
	defer root.Close()
	st, err := root.Stat(".")
	if err != nil {
		return err
	}
	if s, ok := st.Sys().(*syscall.Stat_t); !ok || s.Uid != owner {
		return errors.New(dir + " belongs to another account")
	}
	real, err := filepath.EvalSymlinks(dir)
	if err != nil {
		return err
	}
	mounts := mountPoints()
	var errs []error
	for _, name := range names {
		if name == "" || name == "." || name == ".." || strings.Contains(name, "/") {
			return errors.New("bad name")
		}
		if m := mountUnder(mounts, filepath.Join(real, name)); m != "" {
			errs = append(errs, fmt.Errorf("%s is still mounted: unmount it first", m))
			continue
		}
		if err := root.RemoveAll(name); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

func mountUnder(mounts map[string]bool, p string) string {
	for m := range mounts {
		if m == p || strings.HasPrefix(m, p+"/") {
			return m
		}
	}
	return ""
}
