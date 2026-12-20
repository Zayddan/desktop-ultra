package sysmgr

// Installed packages, search, and what installing or removing would do.

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
)

type Package struct {
	Name    string `json:"name"`
	Arch    string `json:"arch,omitempty"`
	Version string `json:"version,omitempty"`
	Summary string `json:"summary"`
	Size    int64  `json:"size,omitempty"` // installed size, bytes
	// Installed: in search results; Manual: installed on purpose, not as a dependency
	Installed bool `json:"installed"`
	Manual    bool `json:"manual,omitempty"`
}

func InstalledPackages(ctx context.Context) ([]Package, error) {
	var pkgs []Package
	manual := map[string]bool{}
	switch PackageManager() {
	case "apt":
		out, err := command(ctx, "dpkg-query", "-W", "-f=${db:Status-Abbrev}\t${Package}\t${Architecture}\t${Version}\t${Installed-Size}\t${binary:Summary}\n").Output()
		if err != nil {
			return nil, fmt.Errorf("dpkg-query: %w", err)
		}
		for _, line := range strings.Split(string(out), "\n") {
			f := strings.SplitN(line, "\t", 6)
			if len(f) != 6 || !strings.HasPrefix(f[0], "ii") {
				continue
			}
			kib, _ := strconv.ParseInt(f[4], 10, 64)
			pkgs = append(pkgs, Package{Name: f[1], Arch: f[2], Version: f[3], Size: kib * 1024, Summary: f[5], Installed: true})
		}
		if out, err := command(ctx, "apt-mark", "showmanual").Output(); err == nil {
			for _, n := range strings.Fields(string(out)) {
				manual[n] = true
			}
		}
	case "dnf":
		out, err := command(ctx, "rpm", "-qa", "--qf", "%{NAME}\t%{ARCH}\t%{EVR}\t%{SIZE}\t%{SUMMARY}\n").Output()
		if err != nil {
			return nil, fmt.Errorf("rpm: %w", err)
		}
		for _, line := range strings.Split(string(out), "\n") {
			f := strings.SplitN(line, "\t", 5)
			if len(f) != 5 || f[0] == "gpg-pubkey" {
				continue
			}
			size, _ := strconv.ParseInt(f[3], 10, 64)
			pkgs = append(pkgs, Package{Name: f[0], Arch: f[1], Version: f[2], Size: size, Summary: f[4], Installed: true})
		}
		if out, err := command(ctx, "dnf", "-C", "-q", "repoquery", "--userinstalled", "--qf", "%{name}\n").Output(); err == nil {
			for _, n := range strings.Fields(string(out)) {
				manual[n] = true
			}
		}
	default:
		return nil, ErrNoPackageManager
	}
	for i := range pkgs {
		pkgs[i].Manual = manual[pkgs[i].Name]
	}
	sort.Slice(pkgs, func(i, j int) bool {
		if pkgs[i].Name != pkgs[j].Name {
			return pkgs[i].Name < pkgs[j].Name
		}
		return pkgs[i].Arch < pkgs[j].Arch
	})
	return pkgs, nil
}

var searchRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9+._ -]{0,63}$`)

const searchLimit = 200

// SearchPackages finds packages in the repositories: by name or description
// with apt, by name with dnf. Best matches first.
func SearchPackages(ctx context.Context, query string) ([]Package, error) {
	query = strings.TrimSpace(query)
	if !searchRe.MatchString(query) {
		return nil, errors.New("search with letters, digits and + . _ - only")
	}
	words := strings.Fields(strings.ToLower(query))
	var found []Package
	switch PackageManager() {
	case "apt":
		args := []string{"search", "--"}
		for _, w := range words {
			args = append(args, regexp.QuoteMeta(w))
		}
		out, err := command(ctx, "apt-cache", args...).Output()
		if err != nil {
			return nil, fmt.Errorf("apt-cache: %w", err)
		}
		for _, line := range strings.Split(string(out), "\n") {
			if name, sum, ok := strings.Cut(line, " - "); ok && ValidPackage(name) {
				found = append(found, Package{Name: name, Summary: sum})
			}
		}
	case "dnf":
		out, _ := command(ctx, "dnf", "-C", "-q", "repoquery", "--latest-limit=1", "--qf", "%{name}\t%{arch}\t%{evr}\t%{summary}\n", "*"+words[0]+"*").Output()
		seen := map[string]int{}
		native := map[string]bool{"noarch": true, runtimeRPMArch(): true}
		for _, line := range strings.Split(string(out), "\n") {
			f := strings.SplitN(line, "\t", 4)
			if len(f) != 4 || !native[f[1]] {
				continue
			}
			if !allIn(strings.ToLower(f[0]+" "+f[3]), words[1:]) {
				continue
			}
			if _, dup := seen[f[0]]; dup {
				continue
			}
			seen[f[0]] = len(found)
			found = append(found, Package{Name: f[0], Arch: f[1], Version: f[2], Summary: f[3]})
		}
	default:
		return nil, ErrNoPackageManager
	}
	rank := func(p Package) int {
		n := strings.ToLower(p.Name)
		switch {
		case n == words[0]:
			return 0
		case strings.HasPrefix(n, words[0]):
			return 1
		case strings.Contains(n, words[0]):
			return 2
		}
		return 3
	}
	sort.SliceStable(found, func(i, j int) bool {
		ri, rj := rank(found[i]), rank(found[j])
		if ri != rj {
			return ri < rj
		}
		if len(found[i].Name) != len(found[j].Name) {
			return len(found[i].Name) < len(found[j].Name)
		}
		return found[i].Name < found[j].Name
	})
	if len(found) > searchLimit {
		found = found[:searchLimit]
	}
	// which are installed already
	if inst, err := InstalledPackages(ctx); err == nil {
		have := map[string]Package{}
		for _, p := range inst {
			have[p.Name] = p
		}
		for i := range found {
			if p, ok := have[found[i].Name]; ok {
				found[i].Installed, found[i].Manual = true, p.Manual
				if found[i].Version == "" {
					found[i].Version = p.Version
				}
			}
		}
	}
	return found, nil
}

func allIn(s string, words []string) bool {
	for _, w := range words {
		if !strings.Contains(s, w) {
			return false
		}
	}
	return true
}

func runtimeRPMArch() string {
	switch runtime.GOARCH {
	case "amd64":
		return "x86_64"
	case "arm64":
		return "aarch64"
	case "386":
		return "i686"
	}
	return runtime.GOARCH
}

type PlanItem struct {
	Name    string `json:"name"`
	Version string `json:"version,omitempty"`
}

type PackagePlan struct {
	Install  []PlanItem `json:"install"`
	Upgrade  []PlanItem `json:"upgrade"`
	Remove   []PlanItem `json:"remove"`
	Warnings []string   `json:"warnings,omitempty"`
}

// packages whose removal cuts off access to the server, or to Desktop Ultra's admin rights
var removalWarnings = map[string]string{
	"sudo":             "Without sudo, administrative access can't be unlocked in Desktop Ultra any more.",
	"openssh-server":   "SSH access to this server stops.",
	"network-manager":  "The server may lose its network connection.",
	"NetworkManager":   "The server may lose its network connection.",
	"netplan.io":       "The server may lose its network configuration.",
	"ifupdown":         "The server may lose its network configuration.",
	"systemd-resolved": "Name resolution (DNS) may stop working.",
	"ufw":              "The firewall rules it applies are dropped.",
	"firewalld":        "The firewall rules it applies are dropped.",
	"polkit":           "Some system tools may stop working.",
	"dbus":             "Most system services depend on it.",
}

// PlanPackages works out what installing or removing packages would do,
// without changing anything (root: dnf won't simulate otherwise).
func PlanPackages(ctx context.Context, action string, packages []string) (*PackagePlan, error) {
	if action != "install" && action != "remove" {
		return nil, errors.New("unknown action")
	}
	if err := checkPackages(packages); err != nil {
		return nil, err
	}
	var (
		plan *PackagePlan
		err  error
	)
	switch PackageManager() {
	case "apt":
		out, _ := command(ctx, "apt-get", append([]string{"-s", "-q", "-o", "Debug::NoLocking=1", action, "--"}, packages...)...).CombinedOutput()
		plan, err = parseAptPlan(string(out))
	case "dnf":
		out, _ := command(ctx, "dnf", append([]string{"--assumeno", action}, packages...)...).CombinedOutput() // no "--": dnf5 refuses it
		plan, err = parseDnfPlan(string(out))
	default:
		return nil, ErrNoPackageManager
	}
	if err != nil {
		return nil, err
	}
	for _, r := range plan.Remove {
		if w, ok := removalWarnings[r.Name]; ok {
			plan.Warnings = append(plan.Warnings, r.Name+": "+w)
		}
	}
	if len(plan.Install)+len(plan.Upgrade)+len(plan.Remove) == 0 {
		if action == "install" {
			return nil, errors.New("already installed: nothing to do")
		}
		return nil, errors.New("not installed: nothing to do")
	}
	return plan, nil
}

var (
	// "Inst nginx (1.26.3-3 Debian:13.1/stable [amd64])", "Inst libc6 [2.41-11] (2.41-12 …)"
	aptInstRe = regexp.MustCompile(`^Inst (\S+) (\[[^\]]*\] )?\((\S+)`)
	// "Remv nano [8.4-1]"
	aptRemvRe = regexp.MustCompile(`^Remv (\S+)(?: \[([^\]]*)\])?`)
)

func parseAptPlan(out string) (*PackagePlan, error) {
	plan := &PackagePlan{Install: []PlanItem{}, Upgrade: []PlanItem{}, Remove: []PlanItem{}}
	var errs []string
	for _, line := range strings.Split(out, "\n") {
		if m := aptInstRe.FindStringSubmatch(line); m != nil {
			if m[2] != "" {
				plan.Upgrade = append(plan.Upgrade, PlanItem{m[1], m[3]})
			} else {
				plan.Install = append(plan.Install, PlanItem{m[1], m[3]})
			}
		} else if m := aptRemvRe.FindStringSubmatch(line); m != nil {
			plan.Remove = append(plan.Remove, PlanItem{m[1], m[2]})
		} else if e, ok := strings.CutPrefix(line, "E: "); ok {
			errs = append(errs, e)
		} else if strings.Contains(line, "essential packages will be removed") {
			errs = append(errs, "this would remove packages the system can't run without")
		}
	}
	if len(errs) > 0 {
		return nil, errors.New(errs[0])
	}
	return plan, nil
}

// parseDnfPlan reads dnf's transaction table (dnf4 and dnf5):
//
//	Installing:
//	 httpd     x86_64  2.4.62-13.el9   appstream  48 k
//	Installing dependencies:
//	 …
//
// dnf4 puts a long name alone on its line, the rest on the next one.
func parseDnfPlan(out string) (*PackagePlan, error) {
	plan := &PackagePlan{Install: []PlanItem{}, Upgrade: []PlanItem{}, Remove: []PlanItem{}}
	var section *[]PlanItem
	var pending string
	var problems []string
	nothing := false // dnf says there's nothing to do (already installed, not installed)
	for _, line := range strings.Split(out, "\n") {
		trim := strings.TrimSpace(line)
		if strings.HasPrefix(trim, "Nothing to do") || strings.HasPrefix(trim, "No packages marked") || strings.Contains(trim, "is already installed") {
			nothing = true
		}
		switch {
		case trim == "":
			continue
		case strings.HasPrefix(line, "Transaction Summary"):
			section = nil
		case !strings.HasPrefix(line, " ") && strings.HasSuffix(trim, ":"):
			head := strings.ToLower(trim)
			switch {
			case strings.HasPrefix(head, "install"), strings.HasPrefix(head, "reinstall"):
				section = &plan.Install
			case strings.HasPrefix(head, "upgrad"), strings.HasPrefix(head, "downgrad"):
				section = &plan.Upgrade
			case strings.HasPrefix(head, "remov"):
				section = &plan.Remove
			default:
				section = nil
			}
			pending = ""
		case section != nil && strings.HasPrefix(line, " "):
			f := strings.Fields(trim)
			if pending != "" { // the rest of a wrapped line: arch version repo size
				if len(f) >= 2 {
					*section = append(*section, PlanItem{pending, f[1]})
				}
				pending = ""
				continue
			}
			if len(f) == 1 {
				pending = f[0]
				continue
			}
			if len(f) >= 3 && ValidPackage(f[0]) {
				*section = append(*section, PlanItem{f[0], f[2]})
			}
		default:
			if strings.HasPrefix(trim, "No match for argument") || strings.HasPrefix(trim, "Problem") ||
				strings.HasPrefix(trim, "Error") || strings.Contains(trim, "protected packages") ||
				strings.HasPrefix(trim, "Failed to resolve") {
				problems = append(problems, strings.TrimPrefix(trim, "Error: "))
			}
		}
	}
	if len(plan.Install)+len(plan.Upgrade)+len(plan.Remove) == 0 && len(problems) > 0 {
		// "Failed to resolve the transaction:" says less than what follows it
		msg := problems[0]
		if strings.HasPrefix(msg, "Failed to resolve") && len(problems) > 1 {
			msg = problems[1]
		}
		return nil, errors.New(strings.TrimPrefix(msg, "Problem: "))
	}
	if len(plan.Install)+len(plan.Upgrade)+len(plan.Remove) == 0 && !nothing {
		// something dnf said that isn't a plan: pass it on
		for _, line := range strings.Split(out, "\n") {
			t := strings.TrimSpace(line)
			if t != "" && !strings.HasPrefix(t, "Updating and loading") && !strings.HasPrefix(t, "Repositories loaded") && !strings.HasPrefix(t, "Last metadata") {
				return nil, errors.New(t)
			}
		}
	}
	return plan, nil
}
