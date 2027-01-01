package sysmgr

import (
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// ProcessDetails is one process, what started it and what it started.
type ProcessDetails struct {
	Process Process `json:"process"`
	// from the oldest ancestor down to its parent
	Parents  []Process `json:"parents"`
	Children []Process `json:"children"`
	// the systemd service it belongs to; UserUnit: one of the user's own
	Unit     string `json:"unit,omitempty"`
	UserUnit bool   `json:"userUnit,omitempty"`
	// the id of the Docker container it runs in
	Container string `json:"container,omitempty"`
	// only readable for one's own processes
	Exe string `json:"exe,omitempty"`
	Cwd string `json:"cwd,omitempty"`
}

// DetailsOf finds pid among the processes of a snapshot.
func DetailsOf(ps []Process, pid int) (*ProcessDetails, bool) {
	d, ok := family(ps, pid)
	if !ok {
		return nil, false
	}
	base := "/proc/" + strconv.Itoa(pid)
	if cmd := commandLine(pid, 8192); cmd != "" {
		d.Process.Command = cmd
	}
	if b, err := os.ReadFile(base + "/cgroup"); err == nil {
		d.Unit, d.UserUnit, d.Container = cgroupOwner(string(b))
	}
	d.Exe, _ = os.Readlink(base + "/exe")
	d.Cwd, _ = os.Readlink(base + "/cwd")
	return d, true
}

func family(ps []Process, pid int) (*ProcessDetails, bool) {
	byPID := make(map[int]Process, len(ps))
	d := &ProcessDetails{Parents: []Process{}, Children: []Process{}}
	for _, p := range ps {
		byPID[p.PID] = p
		if p.PPID == pid && p.PID != pid {
			d.Children = append(d.Children, p)
		}
	}
	p, ok := byPID[pid]
	if !ok {
		return nil, false
	}
	d.Process = p
	// /proc isn't read at one instant: a reused pid could make a loop
	seen := map[int]bool{pid: true}
	for up, ok := byPID[p.PPID]; ok && !seen[up.PID]; up, ok = byPID[up.PPID] {
		seen[up.PID] = true
		d.Parents = append(d.Parents, up)
	}
	slices.Reverse(d.Parents)
	slices.SortFunc(d.Children, func(a, b Process) int { return a.PID - b.PID })
	return d, true
}

var containerID = regexp.MustCompile(`^(?:docker-)?([0-9a-f]{64})(?:\.scope)?$`)

// cgroupOwner reads /proc/PID/cgroup. systemd puts each service in a group
// of its name, and Docker each container in one of its id. The innermost wins:
// Desktop Ultra's server can itself be in a container.
func cgroupOwner(s string) (unit string, user bool, container string) {
	path := ""
	for line := range strings.SplitSeq(s, "\n") {
		f := strings.SplitN(line, ":", 3)
		if len(f) == 3 && (f[1] == "name=systemd" || (f[0] == "0" && path == "")) {
			path = f[2]
		}
	}
	parts := strings.Split(path, "/")
	for i, part := range slices.Backward(parts) {
		if m := containerID.FindStringSubmatch(part); m != nil && (strings.HasPrefix(part, "docker-") || i > 0 && parts[i-1] == "docker") {
			return "", false, m[1]
		}
		if strings.HasSuffix(part, ".service") {
			user = slices.ContainsFunc(parts[:i], func(p string) bool { return strings.HasPrefix(p, "user@") })
			return part, user, ""
		}
		if strings.HasSuffix(part, ".scope") { // a sign-in session, or systemd itself
			break
		}
	}
	return "", false, ""
}
