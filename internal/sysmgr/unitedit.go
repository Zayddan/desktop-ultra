package sysmgr

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

var (
	ErrUnitExists  = coded("unit_exists", "a service with this name already exists")
	ErrUnitChanged = coded("unit_changed", "this file changed in the meantime: open it again")
)

// UnitEdit is a service's file as its editor saves it.
type UnitEdit struct {
	Name string `json:"name"`
	Text string `json:"text"`
	New  bool   `json:"new"`
	// Version is that of the text the change started from
	Version string `json:"version"`
	// Force saves in spite of what the check found
	Force bool `json:"force"`
	// Start a new service now and at every boot
	Start bool `json:"start"`
}

var newServiceRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9:_.-]{0,99}\.service$`)

func (e UnitEdit) Validate() error {
	if e.New && (!newServiceRe.MatchString(e.Name) || strings.HasPrefix(e.Name, "desktop-ultra")) {
		return coded("unit_name", "a service's name is made of letters, digits, - and _")
	}
	if !ValidUnit(e.Name) || !strings.HasSuffix(e.Name, ".service") {
		return errors.New("invalid service")
	}
	if strings.Contains(e.Text, "\x00") || len(e.Text) > 48<<10 {
		return errors.New("this text can't be saved in a service")
	}
	if e.New && strings.TrimSpace(e.Text) == "" {
		return errors.New("the service is empty")
	}
	return nil
}

func unixLines(s string) string { return strings.ReplaceAll(s, "\r\n", "\n") }

func overridePath(name string) string { return filepath.Join(unitDir, name+".d", "override.conf") }

// unitEditing says how a service is changed: "file" for one of the
// administrator's own, "override" for one that belongs to a package, whose
// file the next update would replace, "" when it can't be.
func unitEditing(name, fragment, load string) string {
	switch {
	case !strings.HasSuffix(name, ".service"), load != "loaded" && load != "bad-setting",
		fragment == "", strings.HasPrefix(fragment, "/run/systemd/transient/"), strings.HasPrefix(name, TaskPrefix), ownJob(name):
		return ""
	case name != "desktop-ultra.service" && fragment == filepath.Join(unitDir, name):
		if st, err := os.Lstat(fragment); err == nil && st.Mode().IsRegular() {
			return "file"
		}
	}
	return "override"
}

// editedText is what the editor changes, "" for an override not made yet.
func editedText(name, mode, fragment string) (string, error) {
	path := fragment
	if mode == "override" {
		path = overridePath(name)
	}
	b, err := os.ReadFile(path)
	if mode == "override" && errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	return unixLines(string(b)), err
}

func unitProp(ctx context.Context, name string) (unitProps, error) {
	u, err := showUnits(ctx, []string{name}, "LoadState,FragmentPath")
	if err != nil {
		return nil, err
	}
	if len(u) != 1 {
		return nil, errors.New("unexpected answer from systemctl")
	}
	return u[0], nil
}

// SaveUnit checks a service's file, then writes it. When the check finds
// something it isn't saved, and what was found is returned. Needs root.
func SaveUnit(ctx context.Context, e UnitEdit) ([]string, error) {
	if err := e.Validate(); err != nil {
		return nil, err
	}
	if !systemdRunning() {
		return nil, ErrNoSystemd
	}
	u, err := unitProp(ctx, e.Name)
	if err != nil {
		return nil, err
	}
	text := strings.TrimRight(unixLines(e.Text), "\n") + "\n"
	fragment, mode := u.get("FragmentPath"), "file"
	path := filepath.Join(unitDir, e.Name)
	if e.New {
		if _, err := os.Lstat(path); err == nil || u.get("LoadState") != "not-found" {
			return nil, ErrUnitExists
		}
	} else {
		if mode = unitEditing(e.Name, fragment, u.get("LoadState")); mode == "" {
			return nil, errors.New("this service can't be edited")
		}
		old, err := editedText(e.Name, mode, fragment)
		if err != nil {
			return nil, err
		}
		if cronVersion(old) != e.Version {
			return nil, ErrUnitChanged
		}
		if mode == "override" {
			path = overridePath(e.Name)
		}
	}
	empty := strings.TrimSpace(text) == ""
	if mode == "file" && empty {
		return nil, errors.New("the service is empty")
	}
	if !e.Force && !empty {
		found, err := checkUnit(ctx, e.Name, mode, fragment, text)
		if err != nil || len(found) > 0 {
			return found, err
		}
	}
	if empty {
		err = os.Remove(path)
		if errors.Is(err, os.ErrNotExist) {
			err = nil
		}
		os.Remove(filepath.Dir(path)) // only when nothing else is in it
	} else {
		if err = os.MkdirAll(filepath.Dir(path), 0o755); err == nil {
			err = writeUnit(path, text)
		}
	}
	if err != nil {
		return nil, err
	}
	if _, err := run(ctx, "systemctl", "daemon-reload"); err != nil {
		return nil, err
	}
	if e.New && e.Start {
		if _, err := run(ctx, "systemctl", "enable", "--", e.Name); err != nil {
			return nil, err
		}
		// one that stops at once shows as failed, with its log
		_, err = run(ctx, "systemctl", "start", "--no-block", "--", e.Name)
	}
	return nil, err
}

// checkUnit has systemd read the service as it would be once saved.
func checkUnit(ctx context.Context, name, mode, fragment, text string) ([]string, error) {
	dir, err := os.MkdirTemp("", "du-unit-")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(dir)
	unit := filepath.Join(dir, name)
	if mode == "override" {
		b, err := os.ReadFile(fragment)
		if err != nil {
			return nil, err
		}
		if err := os.Mkdir(unit+".d", 0o755); err != nil {
			return nil, err
		}
		if err := os.WriteFile(filepath.Join(unit+".d", "override.conf"), []byte(text), 0o644); err != nil {
			return nil, err
		}
		err = os.WriteFile(unit, b, 0o644)
		if err != nil {
			return nil, err
		}
	} else if err := os.WriteFile(unit, []byte(text), 0o644); err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	out, err := command(ctx, "systemd-analyze", "verify", "--man=no", unit).CombinedOutput()
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) && !errors.Is(err, exec.ErrNotFound) {
		return nil, err
	}
	found := unitProblems(string(out), dir, name)
	if account := unitValue(text, "User"); account != "" && !strings.Contains(account, "%") {
		if _, err := user.Lookup(account); err != nil {
			found = append(found, name+": User="+account+": this account doesn't exist")
		}
	}
	return found, nil
}

// unitProblems keeps what systemd-analyze says of this service: it also
// reads those it depends on, and has things to say of them.
func unitProblems(out, dir, name string) []string {
	var found []string
	for line := range strings.SplitSeq(out, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasSuffix(line, "has a bad unit file setting.") {
			continue
		}
		if strings.HasPrefix(line, dir+"/") || strings.HasPrefix(line, name+": ") {
			found = append(found, strings.TrimPrefix(line, dir+"/"))
		}
	}
	return found
}

// DeleteUnit stops and removes one of the administrator's own services.
// Needs root.
func DeleteUnit(ctx context.Context, name string) error {
	if !ValidUnit(name) {
		return errors.New("invalid service")
	}
	u, err := unitProp(ctx, name)
	if err != nil {
		return err
	}
	if unitEditing(name, u.get("FragmentPath"), u.get("LoadState")) != "file" {
		return errors.New("this service can't be deleted here")
	}
	if _, err := run(ctx, "systemctl", "disable", "--now", "--", name); err != nil {
		return err
	}
	if err := os.Remove(filepath.Join(unitDir, name)); err != nil {
		return err
	}
	os.Remove(overridePath(name))
	os.Remove(filepath.Dir(overridePath(name)))
	_, err = run(ctx, "systemctl", "daemon-reload")
	run(ctx, "systemctl", "reset-failed", "--", name)
	return err
}
