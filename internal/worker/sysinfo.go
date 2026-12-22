package worker

import (
	"bufio"
	"net/http"
	"os"
	"runtime"
	"strconv"
	"strings"
)

// sysInfo is read from /proc and /etc as the session user: nothing here
// needs privileges. Fields that can't be read are left empty.
type sysInfo struct {
	Hostname  string    `json:"hostname"`
	OS        string    `json:"os"`
	Kernel    string    `json:"kernel"`
	Arch      string    `json:"arch"`
	CPU       string    `json:"cpu"`
	CPUs      int       `json:"cpus"`
	Uptime    float64   `json:"uptime"` // seconds
	Load      []float64 `json:"load"`
	MemTotal  uint64    `json:"memTotal"` // bytes
	MemAvail  uint64    `json:"memAvailable"`
	DiskTotal uint64    `json:"diskTotal"`
	DiskFree  uint64    `json:"diskFree"`
}

func (h *handler) sysInfo(w http.ResponseWriter, r *http.Request) {
	si := sysInfo{Arch: runtime.GOARCH, CPUs: runtime.NumCPU()}
	si.Hostname, _ = os.Hostname()
	si.OS = osRelease()
	si.Kernel = readTrim("/proc/sys/kernel/osrelease")
	if f := strings.Fields(readTrim("/proc/uptime")); len(f) > 0 {
		si.Uptime, _ = strconv.ParseFloat(f[0], 64)
	}
	for i, f := range strings.Fields(readTrim("/proc/loadavg")) {
		if i >= 3 {
			break
		}
		v, _ := strconv.ParseFloat(f, 64)
		si.Load = append(si.Load, v)
	}
	si.CPU = cpuModel()
	si.MemTotal, si.MemAvail = memInfo()
	si.DiskTotal, si.DiskFree = diskUsage("/")
	writeJSON(w, http.StatusOK, si)
}

func readTrim(p string) string {
	b, err := os.ReadFile(p)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func osRelease() string {
	for _, p := range []string{"/etc/os-release", "/usr/lib/os-release"} {
		for _, line := range strings.Split(readTrim(p), "\n") {
			if v, ok := strings.CutPrefix(line, "PRETTY_NAME="); ok {
				return strings.Trim(v, `"'`)
			}
		}
	}
	return runtime.GOOS
}

func cpuModel() string {
	f, err := os.Open("/proc/cpuinfo")
	if err != nil {
		return ""
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		k, v, ok := strings.Cut(sc.Text(), ":")
		if !ok {
			continue
		}
		switch strings.TrimSpace(k) {
		case "model name", "Model", "cpu model", "Hardware":
			return strings.TrimSpace(v)
		}
	}
	_ = sc.Err() // a read error leaves the model unknown, like no match
	return ""
}

func memInfo() (total, avail uint64) {
	f, err := os.Open("/proc/meminfo")
	if err != nil {
		return 0, 0
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) < 2 {
			continue
		}
		kb, _ := strconv.ParseUint(fields[1], 10, 64)
		switch fields[0] {
		case "MemTotal:":
			total = kb * 1024
		case "MemAvailable:":
			avail = kb * 1024
		}
	}
	if sc.Err() != nil {
		return 0, 0
	}
	return total, avail
}
