package sysmgr

import (
	"errors"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
)

// /etc/fstab: what is mounted at startup. Desktop Ultra adds and removes
// lines of its own, marked with an option mount ignores, and never touches
// the others.

const (
	fstabPath   = "/etc/fstab"
	fstabBackup = "/etc/fstab.before-desktop-ultra"
	fstabMark   = "x-desktop-ultra"
)

type BootMount struct {
	Source  string `json:"source"`
	Mount   string `json:"mount"`
	Type    string `json:"type"`
	Ours    bool   `json:"ours"` // added by Desktop Ultra
	Mounted bool   `json:"mounted"`
	options string
}

var fstabMu sync.Mutex

var fstabEscape = strings.NewReplacer(`\`, `\134`, " ", `\040`, "\t", `\011`, "#", `\043`)

func parseFstab(line string) (BootMount, bool) {
	f := strings.Fields(line)
	if len(f) < 3 || strings.HasPrefix(f[0], "#") {
		return BootMount{}, false
	}
	b := BootMount{Source: unescapeMount(f[0]), Mount: unescapeMount(f[1]), Type: f[2]}
	if len(f) > 3 {
		b.options = f[3]
		b.Ours = slices.Contains(strings.Split(f[3], ","), fstabMark)
	}
	return b, true
}

// BootMounts lists the disks and shares mounted at startup.
func BootMounts() []BootMount {
	out := []BootMount{}
	b, err := os.ReadFile(fstabPath)
	if err != nil {
		return out
	}
	mounted := mountPoints()
	for _, l := range strings.Split(string(b), "\n") {
		if e, ok := parseFstab(l); ok && strings.HasPrefix(e.Mount, "/") && (realFS[e.Type] || e.Type == "auto" || e.Type == "ntfs-3g") {
			e.Mounted = mounted[e.Mount]
			out = append(out, e)
		}
	}
	return out
}

func mountPoints() map[string]bool {
	out := map[string]bool{}
	b, _ := os.ReadFile("/proc/self/mountinfo")
	for _, l := range strings.Split(string(b), "\n") {
		if f := strings.Fields(l); len(f) > 4 {
			out[unescapeMount(f[4])] = true
		}
	}
	return out
}

func addBootMount(path string, e BootMount) error {
	return editFstab(path, func(lines []string) ([]string, error) {
		for _, l := range lines {
			if old, ok := parseFstab(l); ok && old.Mount == e.Mount {
				return nil, errors.New("another disk or share is already mounted there at startup")
			}
		}
		line := strings.Join([]string{fstabEscape.Replace(e.Source), fstabEscape.Replace(e.Mount), e.Type, e.options, "0", "0"}, " ")
		// what will be read at startup must be what was asked
		if back, ok := parseFstab(line); !ok || back.Source != e.Source || back.Mount != e.Mount || !back.Ours || strings.Contains(line, "\n") {
			return nil, errors.New("this can't be written to /etc/fstab")
		}
		return append(lines, line), nil
	})
}

// removeBootMount removes Desktop Ultra's own line for a folder, if any.
func removeBootMount(path, mount string) error {
	return editFstab(path, func(lines []string) ([]string, error) {
		return slices.DeleteFunc(lines, func(l string) bool {
			e, ok := parseFstab(l)
			return ok && e.Ours && e.Mount == mount
		}), nil
	})
}

func editFstab(path string, change func([]string) ([]string, error)) error {
	fstabMu.Lock()
	defer fstabMu.Unlock()
	st, err := os.Lstat(path)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	mode := os.FileMode(0o644)
	var old []byte
	if err == nil {
		if !st.Mode().IsRegular() {
			return errors.New("/etc/fstab is managed by the system and can't be changed here")
		}
		mode = st.Mode().Perm()
		if old, err = os.ReadFile(path); err != nil {
			return err
		}
	}
	lines, err := change(strings.Split(strings.TrimRight(string(old), "\n"), "\n"))
	if err != nil {
		return err
	}
	text := strings.TrimLeft(strings.Join(lines, "\n"), "\n") + "\n"
	if text == string(old) {
		return nil
	}
	backup := filepath.Join(filepath.Dir(path), filepath.Base(fstabBackup))
	if _, err := os.Stat(backup); os.IsNotExist(err) && len(old) > 0 {
		if err := os.WriteFile(backup, old, mode); err != nil {
			return err
		}
	}
	return replaceFile(path, []byte(text), mode)
}

// replaceFile: a crash or a power cut leaves the old file or the new one,
// never half of it.
func replaceFile(path string, data []byte, mode os.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+".*")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err == nil {
		err = f.Chmod(mode)
	}
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
