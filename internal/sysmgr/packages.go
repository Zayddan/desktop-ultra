package sysmgr

// Packages: apt (Debian, Ubuntu…) or dnf (Fedora, RHEL, Rocky, Alma…).
// Reading (updates, installed packages, search) needs no privilege. What
// changes the system (checking for updates, installing, updating, removing)
// runs as root in a transient systemd unit: the job goes on if the browser
// closes, the administrative session ends or Desktop Ultra restarts, so the
// package manager is never stopped halfway. Its output goes to the journal,
// where the job is followed from. One job at a time.

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

const PackageUnit = "desktop-ultra-packages.service"

// PackageManager: "apt", "dnf", or "" when this system's isn't supported.
func PackageManager() string {
	if has("apt-get") && has("dpkg-query") {
		return "apt"
	}
	if has("dnf") && has("rpm") {
		return "dnf"
	}
	return ""
}

func has(bin string) bool {
	_, err := exec.LookPath(bin)
	return err == nil
}

var ErrNoPackageManager = errors.New("this server uses neither apt nor dnf: packages can't be managed here yet")

type PackageJob struct {
	// refresh (check for updates), upgrade (update everything), update (update
	// these packages), install, remove
	Kind     string   `json:"kind"`
	Packages []string `json:"packages,omitempty"`
	Running  bool     `json:"running"`
	Success  bool     `json:"success"`
	ExitCode int      `json:"exitCode"`
	Started  int64    `json:"started"`  // Unix ms
	Finished int64    `json:"finished"` // Unix ms, 0 while running
	// Phase and Percent come from the output ("Installing nginx", 42); -1: unknown
	Phase   string  `json:"phase"`
	Percent float64 `json:"percent"`
	// Lines of output from index Since on (when asked for)
	Lines []string `json:"lines,omitempty"`
	Since int      `json:"since"`
	Total int      `json:"total"`
}

var jobTitles = map[string]string{
	"refresh": "check for software updates",
	"upgrade": "install all software updates",
	"update":  "install software updates",
	"install": "install packages",
	"remove":  "remove packages",
}

const jobPrefix = "Desktop Ultra: "

var pkgNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9+._-]{0,127}(:[a-z0-9_]{1,16})?$`)

// ValidPackage reports whether name is a plausible package name (never an option).
func ValidPackage(name string) bool { return pkgNameRe.MatchString(name) }

func checkPackages(packages []string) error {
	if len(packages) == 0 || len(packages) > 2000 {
		return errors.New("choose the packages")
	}
	for _, p := range packages {
		if !ValidPackage(p) {
			return fmt.Errorf("invalid package name %q", p)
		}
	}
	return nil
}

func jobCommand(mgr, kind string, packages []string) []string {
	if mgr == "dnf" {
		// no "--" before the names: dnf5 refuses it (names never start with "-")
		switch kind {
		case "refresh":
			return []string{"dnf", "-y", "makecache", "--refresh"}
		case "upgrade":
			return []string{"dnf", "-y", "upgrade"}
		case "update":
			return append([]string{"dnf", "-y", "upgrade"}, packages...)
		case "install":
			return append([]string{"dnf", "-y", "install"}, packages...)
		case "remove":
			return append([]string{"dnf", "-y", "remove"}, packages...)
		}
		return nil
	}
	// apt closes the status descriptor for the packages' scripts: with 1, they
	// fail on their first line of output
	apt := []string{"/bin/sh", "-c", `exec "$@" 3>&1`, "sh", "apt-get", "-q", "-o", "APT::Status-Fd=3", "-o", "Dpkg::Use-Pty=0", "-o", "DPkg::Lock::Timeout=600"}
	if kind == "refresh" {
		return append(apt, "update")
	}
	// never ask; keep the configuration files the administrator changed
	apt = append(apt, "-y", "-o", "Dpkg::Options::=--force-confdef", "-o", "Dpkg::Options::=--force-confold")
	switch kind {
	case "upgrade":
		return append(apt, "upgrade", "--with-new-pkgs")
	case "update":
		return append(append(apt, "install", "--only-upgrade", "--"), packages...)
	case "install":
		return append(append(apt, "install", "--"), packages...)
	case "remove":
		return append(append(apt, "remove", "--"), packages...)
	}
	return nil
}

// StartPackageJob starts a job (root).
func StartPackageJob(ctx context.Context, kind string, packages []string) error {
	mgr := PackageManager()
	if mgr == "" {
		return ErrNoPackageManager
	}
	if !systemdRunning() {
		return ErrNoSystemd
	}
	title, ok := jobTitles[kind]
	if !ok {
		return errors.New("unknown package job")
	}
	switch kind {
	case "refresh", "upgrade":
		packages = nil
	default:
		if err := checkPackages(packages); err != nil {
			return err
		}
	}
	starting.Lock()
	defer starting.Unlock()
	if j, _ := PackageJobStatus(ctx, -1); j != nil && j.Running {
		return errors.New("the package manager is busy with another job: wait for it to finish")
	}
	// forget the previous run (kept until now to show how it ended)
	run(ctx, "systemctl", "stop", PackageUnit)
	run(ctx, "systemctl", "reset-failed", PackageUnit)

	desc := jobPrefix + title
	if len(packages) > 0 {
		desc += ": " + strings.Join(packages, " ")
	}
	if len(desc) > 1000 {
		desc = desc[:1000]
	}
	args := []string{
		"--unit=" + PackageUnit, "--description=" + desc,
		"--property=Type=exec", "--property=RemainAfterExit=yes",
		"--setenv=DEBIAN_FRONTEND=noninteractive", "--setenv=NEEDRESTART_MODE=a",
		"--setenv=APT_LISTCHANGES_FRONTEND=none", "--setenv=LC_ALL=C",
		"--",
	}
	_, err := run(ctx, "systemd-run", append(args, jobCommand(mgr, kind, packages)...)...)
	return err
}

// PackageJobStatus reads the last job. With since >= 0, its output lines from
// that index are included (reading the journal of a system unit needs root,
// or the adm / systemd-journal group). nil when there was no job.
func PackageJobStatus(ctx context.Context, since int) (*PackageJob, error) {
	if !systemdRunning() {
		return nil, nil
	}
	out, err := run(ctx, "systemctl", "show", PackageUnit, "--property=LoadState,ActiveState,SubState,Result,ExecMainStatus,InvocationID,Description,ExecMainStartTimestamp,ExecMainExitTimestamp")
	if err != nil {
		return nil, err
	}
	p := map[string]string{}
	for _, line := range strings.Split(string(out), "\n") {
		if k, v, ok := strings.Cut(line, "="); ok {
			p[k] = v
		}
	}
	if p["LoadState"] == "not-found" || p["InvocationID"] == "" {
		return nil, nil
	}
	j := &PackageJob{Kind: "update", Percent: -1}
	if rest, ok := strings.CutPrefix(p["Description"], jobPrefix); ok {
		title, pkgs, _ := strings.Cut(rest, ": ")
		for k, t := range jobTitles {
			if t == title {
				j.Kind = k
			}
		}
		j.Packages = strings.Fields(pkgs)
	}
	j.Running = p["ActiveState"] == "activating" || p["ActiveState"] == "deactivating" || (p["ActiveState"] == "active" && p["SubState"] == "running")
	j.ExitCode, _ = strconv.Atoi(p["ExecMainStatus"])
	j.Success = !j.Running && p["Result"] == "success" && j.ExitCode == 0
	j.Started = parseSystemdTime(p["ExecMainStartTimestamp"])
	if !j.Running {
		j.Finished = parseSystemdTime(p["ExecMainExitTimestamp"])
	}
	jout, _ := command(ctx, "journalctl", "--no-pager", "-o", "cat", "_SYSTEMD_INVOCATION_ID="+p["InvocationID"]).Output()
	lines := j.readOutput(string(jout))
	j.Total = len(lines)
	if since >= 0 {
		since = min(since, len(lines))
		j.Since = since
		j.Lines = lines[since:]
	}
	if !j.Running {
		j.Percent = 100
	}
	return j, nil
}

var (
	// dnf: "(2/5): nano-8.1-1.fc41.x86_64.rpm  1.2 MB/s | 691 kB  00:00"
	dnfDownloadRe = regexp.MustCompile(`^\((\d+)/(\d+)\): (\S+)`)
	// dnf4: "  Installing   : nano-5.6.1-7.el9.x86_64     1/1"
	dnfStepRe = regexp.MustCompile(`^\s+(\S.*?)\s*:\s+(\S+)\s+(\d+)/(\d+)\s*$`)
	// dnf5: "[3/5] Installing nano-0:8.1-1.fc41.x86_64  100% | …"
	dnf5StepRe = regexp.MustCompile(`^\[\s*(\d+)/(\d+)\]\s+(.*?)(\s+\d+%.*)?$`)
)

// readOutput turns the job's output into log lines, and its progress into
// Phase and Percent. apt reports both on its status lines (APT::Status-Fd);
// dnf has counters in its lines.
func (j *PackageJob) readOutput(out string) []string {
	var lines []string
	for _, line := range strings.Split(strings.TrimRight(out, "\n"), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		// apt: pmstatus:<package>:<percent>:<message>, dlstatus:<n>:<percent>:<message>
		if kind, rest, ok := strings.Cut(line, ":"); ok && (kind == "pmstatus" || kind == "dlstatus") {
			parts := strings.SplitN(rest, ":", 3)
			if len(parts) == 3 {
				if pct, err := strconv.ParseFloat(parts[1], 64); err == nil {
					j.Percent = pct
				}
				j.Phase = parts[2]
				if kind == "dlstatus" {
					j.Phase = "Downloading: " + parts[2]
				}
			}
			continue
		}
		if rest, ok := strings.CutPrefix(line, "pmconffile:"); ok {
			line = rest
		} else if rest, ok := strings.CutPrefix(line, "pmerror:"); ok {
			line = rest
		}
		if m := dnfDownloadRe.FindStringSubmatch(line); m != nil {
			j.Phase = "Downloading: " + m[3]
			j.Percent = ratio(m[1], m[2])
		} else if m := dnfStepRe.FindStringSubmatch(line); m != nil {
			j.Phase = m[1] + " " + m[2]
			j.Percent = ratio(m[3], m[4])
		} else if m := dnf5StepRe.FindStringSubmatch(line); m != nil {
			j.Phase = m[3]
			j.Percent = ratio(m[1], m[2])
		}
		lines = append(lines, line)
	}
	return lines
}

func ratio(a, b string) float64 {
	n, _ := strconv.ParseFloat(a, 64)
	d, _ := strconv.ParseFloat(b, 64)
	if d <= 0 {
		return -1
	}
	return min(100, n/d*100)
}

// "Sat 2026-12-19 13:40:12 CET"
func parseSystemdTime(s string) int64 {
	s = strings.TrimSpace(s)
	if s == "" || s == "n/a" {
		return 0
	}
	if i := strings.IndexByte(s, ' '); i > 0 && i <= 4 {
		s = s[i+1:]
	}
	// the zone is the server's own (abbreviations like "CET" are ambiguous for Go)
	if i := strings.LastIndexByte(s, ' '); i > 0 {
		s = s[:i]
	}
	t, err := time.ParseInLocation("2006-01-02 15:04:05", s, time.Local)
	if err != nil {
		return 0
	}
	return t.UnixMilli()
}

// Reboot restarts the server (root).
func Reboot(ctx context.Context) error {
	if !systemdRunning() {
		return ErrNoSystemd
	}
	_, err := run(ctx, "systemctl", "reboot", "--message=Restart from Desktop Ultra")
	return err
}
