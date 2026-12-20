package sysmgr

// Software updates: what can be updated, from the package lists as they were
// last refreshed. No privilege needed; checking and installing are jobs
// (packages.go).

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

type Update struct {
	Name     string `json:"name"`
	Arch     string `json:"arch"`
	From     string `json:"from"`
	To       string `json:"to"`
	Origin   string `json:"origin"` // where it comes from: "trixie-security", "baseos"…
	Security bool   `json:"security"`
	Summary  string `json:"summary"`
}

type UpdatesInfo struct {
	// Manager: "apt", "dnf", or "" when this system's isn't supported
	Manager string   `json:"manager"`
	Updates []Update `json:"updates"`
	// LastCheck: when the package lists were last refreshed (Unix ms, 0: unknown)
	LastCheck      int64       `json:"lastCheck"`
	RebootRequired bool        `json:"rebootRequired"`
	RebootPackages []string    `json:"rebootPackages,omitempty"`
	Job            *PackageJob `json:"job,omitempty"`
}

func ListUpdates(ctx context.Context) (*UpdatesInfo, error) {
	info := &UpdatesInfo{Updates: []Update{}, Manager: PackageManager()}
	var err error
	switch info.Manager {
	case "apt":
		info.Updates, err = aptUpdates(ctx)
		info.LastCheck = newestMtime("/var/lib/apt/periodic/update-success-stamp", "/var/lib/apt/lists/partial", "/var/lib/apt/lists", "/var/cache/apt/pkgcache.bin")
	case "dnf":
		info.Updates = dnfUpdates(ctx)
		info.LastCheck = dnfLastCheck()
	default:
		return info, nil
	}
	if err != nil {
		return nil, err
	}
	sort.SliceStable(info.Updates, func(i, j int) bool {
		a, b := info.Updates[i], info.Updates[j]
		if a.Security != b.Security {
			return a.Security
		}
		return a.Name < b.Name
	})
	info.RebootRequired, info.RebootPackages = rebootRequired(ctx, info.Manager)
	return info, nil
}

// "name/suite1,suite2 2.0-1 amd64 [upgradable from: 1.0-1]"
var upgradableRe = regexp.MustCompile(`^([a-z0-9][a-z0-9+.-]*)/(\S+)\s+(\S+)\s+(\S+)\s+\[upgradable from: ([^\]]+)\]`)

func aptUpdates(ctx context.Context) ([]Update, error) {
	out, err := command(ctx, "apt", "list", "--upgradable").Output()
	if err != nil {
		return nil, err
	}
	ups := parseAptUpgradable(out)
	if len(ups) > 0 {
		names := make([]string, len(ups))
		for i, u := range ups {
			names[i] = u.Name
		}
		sums := dpkgSummaries(ctx, names)
		for i := range ups {
			ups[i].Summary = sums[ups[i].Name]
		}
	}
	return ups, nil
}

func parseAptUpgradable(out []byte) []Update {
	ups := []Update{}
	sc := bufio.NewScanner(bytes.NewReader(out))
	for sc.Scan() {
		m := upgradableRe.FindStringSubmatch(sc.Text())
		if m == nil {
			continue
		}
		ups = append(ups, Update{
			Name: m[1], Origin: m[2], To: m[3], Arch: m[4], From: m[5],
			Security: strings.Contains(m[2], "security"),
		})
	}
	return ups
}

// dpkgSummaries: the one-line description of installed packages.
func dpkgSummaries(ctx context.Context, names []string) map[string]string {
	args := append([]string{"-W", "-f=${Package}\t${binary:Summary}\n", "--"}, names...)
	out, _ := command(ctx, "dpkg-query", args...).Output() // unknown names only make it exit 1
	res := map[string]string{}
	for _, line := range strings.Split(string(out), "\n") {
		if name, sum, ok := strings.Cut(line, "\t"); ok && res[name] == "" {
			res[name] = sum
		}
	}
	return res
}

func dnfUpdates(ctx context.Context) []Update {
	// -C: from the cache, which a normal user can read; exit 100: updates
	out, _ := command(ctx, "dnf", "-C", "-q", "check-update").Output()
	ups := parseDnfCheckUpdate(out)
	if len(ups) == 0 {
		return ups
	}
	keys := make([]string, len(ups))
	for i, u := range ups {
		keys[i] = u.Name + "." + u.Arch
	}
	q, _ := command(ctx, "rpm", append([]string{"-q", "--qf", "%{NAME}.%{ARCH}\t%{EVR}\t%{SUMMARY}\n", "--"}, keys...)...).Output()
	inst := map[string][2]string{}
	for _, line := range strings.Split(string(q), "\n") {
		if f := strings.SplitN(line, "\t", 3); len(f) == 3 {
			inst[f[0]] = [2]string{f[1], f[2]}
		}
	}
	sec := map[string]bool{}
	adv, _ := command(ctx, "dnf", "-C", "-q", "updateinfo", "list", "--security").Output()
	for name := range parseDnfAdvisories(adv) {
		sec[name] = true
	}
	for i := range ups {
		v := inst[ups[i].Name+"."+ups[i].Arch]
		ups[i].From, ups[i].Summary = v[0], v[1]
		ups[i].Security = sec[ups[i].Name]
	}
	return ups
}

// parseDnfCheckUpdate: "name.arch  [epoch:]version-release  repo" lines.
func parseDnfCheckUpdate(out []byte) []Update {
	ups := []Update{}
	for _, line := range strings.Split(string(out), "\n") {
		if strings.HasPrefix(line, "Obsoleting") {
			break // what follows lists replaced packages
		}
		f := strings.Fields(line)
		if len(f) != 3 || line[0] == ' ' {
			continue
		}
		i := strings.LastIndexByte(f[0], '.')
		if i <= 0 || !ValidPackage(f[0][:i]) {
			continue
		}
		ups = append(ups, Update{Name: f[0][:i], Arch: f[0][i+1:], To: f[1], Origin: f[2]})
	}
	return ups
}

// parseDnfAdvisories: the names of the packages in security advisories.
// dnf4: "RLSA-2026:100686 Important/Sec. curl-minimal-7.76.1-44.el9_9.1.x86_64"
// dnf5: "FEDORA-2026-1234 security Moderate xz-1:5.8.1-4.fc41.x86_64 2026-…"
func parseDnfAdvisories(out []byte) map[string]bool {
	res := map[string]bool{}
	for _, line := range strings.Split(string(out), "\n") {
		if !strings.Contains(strings.ToLower(line), "sec") {
			continue
		}
		for _, f := range strings.Fields(line) {
			if name := nevraName(f); name != "" {
				res[name] = true
			}
		}
	}
	return res
}

// nevraName: "glibc-common-2.34-290.el9_9.2.x86_64" -> "glibc-common"; "" if it isn't one.
func nevraName(s string) string {
	i := strings.LastIndexByte(s, '.')
	if i <= 0 {
		return ""
	}
	switch s[i+1:] {
	case "x86_64", "noarch", "i686", "aarch64", "ppc64le", "s390x", "armv7hl", "riscv64":
	default:
		return ""
	}
	s = s[:i]
	for range 2 { // version and release
		j := strings.LastIndexByte(s, '-')
		if j <= 0 {
			return ""
		}
		s = s[:j]
	}
	if !ValidPackage(s) {
		return ""
	}
	return s
}

// dnfLastCheck: when the repositories' metadata was last downloaded.
func dnfLastCheck() int64 {
	var paths []string
	for _, dir := range []string{"/var/cache/dnf", "/var/cache/libdnf5"} {
		paths = append(paths, dir)
		if m, err := filepath.Glob(dir + "/*/repodata"); err == nil {
			paths = append(paths, m...)
		}
		if m, err := filepath.Glob(dir + "/*.solv"); err == nil {
			paths = append(paths, m...)
		}
	}
	return newestMtime(paths...)
}

func newestMtime(paths ...string) int64 {
	var t time.Time
	for _, p := range paths {
		if st, err := os.Stat(p); err == nil && st.ModTime().After(t) {
			t = st.ModTime()
		}
	}
	if t.IsZero() {
		return 0
	}
	return t.UnixMilli()
}

// rebootRequired: Debian and Ubuntu leave a flag file; on dnf systems,
// needs-restarting compares the boot time with core packages' updates.
func rebootRequired(ctx context.Context, mgr string) (bool, []string) {
	if _, err := os.Stat("/run/reboot-required"); err == nil {
		var pkgs []string
		if b, err := os.ReadFile("/run/reboot-required.pkgs"); err == nil {
			seen := map[string]bool{}
			for _, p := range strings.Fields(string(b)) {
				if !seen[p] {
					seen[p] = true
					pkgs = append(pkgs, p)
				}
			}
		}
		return true, pkgs
	}
	if mgr == "dnf" && has("needs-restarting") {
		ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		err := command(ctx, "needs-restarting", "-r").Run()
		var ee *exec.ExitError
		if errors.As(err, &ee) && ee.ExitCode() == 1 {
			return true, nil
		}
	}
	return false, nil
}
