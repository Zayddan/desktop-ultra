// Package sysmgr reads and manages the system: systemd services, the
// journal and processes. The same code runs unprivileged in the user's
// worker (reading) and as root in the admin helper started through sudo
// (changing things), so every input is validated here.
package sysmgr

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"syscall"
	"time"
)

var ErrNoSystemd = errors.New("systemd is not running on this system")

type Service struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	Load        string `json:"load"`   // loaded, not-found, masked, …
	Active      string `json:"active"` // active, inactive, failed, activating, …
	Sub         string `json:"sub"`    // running, exited, dead, …
	State       string `json:"state"`  // unit file state: enabled, disabled, static, masked, …
	Preset      string `json:"preset"`
}

var unitRe = regexp.MustCompile(`^[A-Za-z0-9:_.@\\-]{1,200}\.(service|socket|timer|target|path|mount)$`)

// ValidUnit reports whether name is a plausible unit name (never an option).
func ValidUnit(name string) bool {
	return unitRe.MatchString(name) && !strings.HasPrefix(name, "-")
}

func command(ctx context.Context, name string, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = append(os.Environ(), "LC_ALL=C", "SYSTEMD_COLORS=0", "SYSTEMD_PAGER=", "PAGER=cat", "SYSTEMD_LESS=")
	switch name {
	case "dnf", "rpm", "needs-restarting":
		// killed outright as root, they can leave rpm's database locked on
		// RHEL 8: nothing installs any more. SIGTERM lets them close it
		cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
		cmd.WaitDelay = 30 * time.Second
	}
	return cmd
}

// systemdRunning: same test as sd_booted().
func systemdRunning() bool {
	st, err := os.Stat("/run/systemd/system")
	return err == nil && st.IsDir()
}

func run(ctx context.Context, name string, args ...string) ([]byte, error) {
	var stderr bytes.Buffer
	cmd := command(ctx, name, args...)
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		if msg := strings.TrimSpace(stderr.String()); msg != "" {
			return out, errors.New(firstLine(msg))
		}
		return out, err
	}
	return out, nil
}

func firstLine(s string) string {
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		return s[:i]
	}
	return s
}

// ownJob: a job Desktop Ultra ran as a transient unit. It stays loaded so the
// app that started it can show how it ended.
func ownJob(unit string) bool {
	return unit == PackageUnit || unit == "desktop-ultra-update.service" ||
		strings.HasPrefix(unit, "desktop-ultra-compose-") || strings.HasPrefix(unit, "desktop-ultra-apply-")
}

// ListServices merges loaded units with installed unit files, so disabled
// services that are not loaded are listed too.
func ListServices(ctx context.Context) ([]Service, error) {
	if !systemdRunning() {
		return nil, ErrNoSystemd
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	byName := map[string]*Service{}
	out, err := run(ctx, "systemctl", "list-units", "--type=service", "--all", "--no-legend", "--plain", "--no-pager")
	if err != nil {
		return nil, err
	}
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) > 0 && !strings.HasSuffix(f[0], ".service") {
			f = f[1:] // "●" marker in front of failed / not-found units
		}
		if len(f) < 4 {
			continue
		}
		byName[f[0]] = &Service{Name: f[0], Load: f[1], Active: f[2], Sub: f[3], Description: strings.Join(f[4:], " ")}
	}

	out, err = run(ctx, "systemctl", "list-unit-files", "--type=service", "--no-legend", "--no-pager")
	if err == nil {
		sc = bufio.NewScanner(bytes.NewReader(out))
		for sc.Scan() {
			f := strings.Fields(sc.Text())
			if len(f) < 2 || strings.Contains(f[0], "@.") {
				continue // templates (foo@.service) are not services by themselves
			}
			s := byName[f[0]]
			if s == nil {
				s = &Service{Name: f[0], Load: "unloaded", Active: "inactive", Sub: "dead"}
				byName[f[0]] = s
			}
			s.State = f[1]
			if len(f) > 2 {
				s.Preset = f[2]
			}
		}
	}

	list := make([]Service, 0, len(byName))
	for _, s := range byName {
		if s.Load == "not-found" && s.State == "" {
			continue // referenced but not installed: noise
		}
		if ownJob(s.Name) {
			continue
		}
		list = append(list, *s)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Name < list[j].Name })
	return list, nil
}

var showProps = []string{
	"Id", "Description", "LoadState", "ActiveState", "SubState", "UnitFileState", "UnitFilePreset",
	"FragmentPath", "MainPID", "ActiveEnterTimestamp", "InactiveEnterTimestamp", "ExecMainStartTimestamp",
	"MemoryCurrent", "CPUUsageNSec", "TasksCurrent", "Restart", "NRestarts", "User", "Type",
	"Requires", "Wants", "WantedBy", "After", "Documentation", "Result", "ExecMainStatus", "CanReload",
}

func ServiceDetail(ctx context.Context, name string) (map[string]any, error) {
	if !ValidUnit(name) {
		return nil, fmt.Errorf("invalid unit name")
	}
	if !systemdRunning() {
		return nil, ErrNoSystemd
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := run(ctx, "systemctl", "show", "--no-pager", "-p", strings.Join(showProps, ","), "--", name)
	if err != nil {
		return nil, err
	}
	props := map[string]any{}
	sc := bufio.NewScanner(bytes.NewReader(out))
	sc.Buffer(make([]byte, 64*1024), 1<<20)
	for sc.Scan() {
		k, v, ok := strings.Cut(sc.Text(), "=")
		if !ok {
			continue
		}
		switch k {
		case "MemoryCurrent", "CPUUsageNSec", "TasksCurrent", "MainPID", "NRestarts", "ExecMainStatus":
			n, err := strconv.ParseUint(v, 10, 64)
			if err != nil || n == 1<<64-1 {
				continue // "[not set]" or UINT64_MAX: unknown
			}
			props[k] = n
		case "ActiveEnterTimestamp", "InactiveEnterTimestamp":
			if ms := parseSystemdTime(v); ms > 0 {
				props[k] = ms // written in the server's time zone, not the browser's
			}
		default:
			props[k] = v
		}
	}
	if p, _ := props["FragmentPath"].(string); p != "" {
		if b, err := readCapped(p, 256<<10); err == nil {
			props["UnitFile"] = string(b)
		}
	}
	load, _ := props["LoadState"].(string)
	fragment, _ := props["FragmentPath"].(string)
	if mode := unitEditing(name, fragment, load); mode != "" {
		if text, err := editedText(name, mode, fragment); err == nil {
			props["Editing"], props["EditText"], props["EditVersion"] = mode, text, cronVersion(text)
		}
	}
	return props, nil
}

func readCapped(path string, max int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	buf := make([]byte, max)
	n, err := f.Read(buf)
	if err != nil && n == 0 {
		return nil, err
	}
	return buf[:n], nil
}

var unitActions = map[string]bool{
	"start": true, "stop": true, "restart": true, "reload": true,
	"enable": true, "disable": true, "mask": true, "unmask": true,
}

// UnitAction runs `systemctl <action> -- <unit>`. Needs root.
func UnitAction(ctx context.Context, unit, action string) error {
	if !ValidUnit(unit) {
		return fmt.Errorf("invalid unit name")
	}
	if !unitActions[action] {
		return fmt.Errorf("unknown action %q", action)
	}
	if !systemdRunning() {
		return ErrNoSystemd
	}
	ctx, cancel := context.WithTimeout(ctx, 90*time.Second)
	defer cancel()
	cmd := command(ctx, "systemctl", "--no-ask-password", action, "--", unit)
	out, err := cmd.CombinedOutput()
	if err != nil {
		if msg := strings.TrimSpace(string(out)); msg != "" {
			return errors.New(firstLine(msg))
		}
		return err
	}
	return nil
}
