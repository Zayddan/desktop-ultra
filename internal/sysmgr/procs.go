package sysmgr

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"os/user"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Process struct {
	PID     int     `json:"pid"`
	PPID    int     `json:"ppid"`
	UID     int     `json:"uid"`
	User    string  `json:"user"`
	Name    string  `json:"name"`
	Command string  `json:"command"`
	State   string  `json:"state"`
	CPU     float64 `json:"cpu"` // % of all cores, 0-100
	RSS     uint64  `json:"rss"` // bytes
	Threads int     `json:"threads"`
	Start   int64   `json:"start"` // unix seconds
}

type Snapshot struct {
	Time      int64     `json:"time"`
	CPU       float64   `json:"cpu"` // % of all cores, 0-100
	CPUs      int       `json:"cpus"`
	MemTotal  uint64    `json:"memTotal"`
	MemUsed   uint64    `json:"memUsed"`
	SwapTotal uint64    `json:"swapTotal"`
	SwapUsed  uint64    `json:"swapUsed"`
	Load      []float64 `json:"load"`
	Processes []Process `json:"processes"`
}

const clkTck = 100 // USER_HZ: 100 on every mainstream Linux build

// Sampler keeps the previous sample to compute CPU percentages.
type Sampler struct {
	mu        sync.Mutex
	prevTicks map[int]uint64
	prevTime  time.Time
	prevTotal uint64
	prevIdle  uint64
	cpu       float64         // the last measure
	procCPU   map[int]float64 // the last measure, by pid
	users     map[int]string
}

// minMeasure: the kernel counts CPU time in steps of 10 ms, so a shorter
// measure would be mostly noise. Several windows can ask at the same moment.
const minMeasure = time.Second

func NewSampler() *Sampler {
	return &Sampler{prevTicks: map[int]uint64{}, procCPU: map[int]float64{}, users: map[int]string{}}
}

func (s *Sampler) userName(uid int) string {
	if n, ok := s.users[uid]; ok {
		return n
	}
	n := strconv.Itoa(uid)
	if u, err := user.LookupId(n); err == nil {
		n = u.Username
	}
	s.users[uid] = n
	return n
}

// Sample reads /proc. The first call reports 0% CPU everywhere.
func (s *Sampler) Sample() (*Snapshot, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	dirs, err := os.ReadDir("/proc")
	if err != nil {
		return nil, errors.New("process information is not available on this system")
	}
	now := time.Now()
	total, idle, cpus := cpuTimes()
	first := s.prevTime.IsZero()
	elapsed := now.Sub(s.prevTime)
	measure := first || elapsed >= minMeasure
	btime := bootTime()
	page := uint64(os.Getpagesize())

	snap := &Snapshot{Time: now.UnixMilli(), Processes: make([]Process, 0, len(dirs))}
	ticks := make(map[int]uint64, len(dirs))
	procCPU := make(map[int]float64, len(dirs))
	for _, d := range dirs {
		pid, err := strconv.Atoi(d.Name())
		if err != nil {
			continue
		}
		p, t, ok := readProc(pid, btime, page)
		if !ok {
			continue
		}
		ticks[pid] = t
		if !measure {
			p.CPU = s.procCPU[pid]
		} else if prev, ok := s.prevTicks[pid]; ok && !first {
			p.CPU = cpuShare(prev, t, elapsed, cpus)
			procCPU[pid] = p.CPU
		}
		p.User = s.userName(p.UID)
		snap.Processes = append(snap.Processes, p)
	}
	if measure {
		// idle can go back a little (iowait), which must not wrap around
		if dt := float64(total) - float64(s.prevTotal); !first && dt > 0 {
			s.cpu = min(100, max(0, (dt-(float64(idle)-float64(s.prevIdle)))/dt*100))
		}
		s.prevTicks, s.procCPU, s.prevTime = ticks, procCPU, now
		s.prevTotal, s.prevIdle = total, idle
	}
	snap.CPU, snap.CPUs = s.cpu, cpus

	mem := meminfo()
	snap.MemTotal = mem["MemTotal"]
	if avail, ok := mem["MemAvailable"]; ok && snap.MemTotal >= avail {
		snap.MemUsed = snap.MemTotal - avail
	}
	snap.SwapTotal = mem["SwapTotal"]
	if snap.SwapTotal >= mem["SwapFree"] {
		snap.SwapUsed = snap.SwapTotal - mem["SwapFree"]
	}
	if b, err := os.ReadFile("/proc/loadavg"); err == nil {
		f := strings.Fields(string(b))
		for _, f := range f[:min(3, len(f))] {
			v, _ := strconv.ParseFloat(f, 64)
			snap.Load = append(snap.Load, v)
		}
	}
	return snap, nil
}

// cpuShare turns the ticks a process used into a % of all cores.
func cpuShare(prev, now uint64, elapsed time.Duration, cpus int) float64 {
	if now < prev || elapsed <= 0 {
		return 0
	}
	return min(100, float64(now-prev)/clkTck/elapsed.Seconds()/float64(max(1, cpus))*100)
}

func readProc(pid int, btime int64, page uint64) (Process, uint64, bool) {
	base := "/proc/" + strconv.Itoa(pid)
	stat, err := os.ReadFile(base + "/stat")
	if err != nil {
		return Process{}, 0, false
	}
	open := bytes.IndexByte(stat, '(')
	end := bytes.LastIndexByte(stat, ')')
	if open < 0 || end < open {
		return Process{}, 0, false
	}
	p := Process{PID: pid, Name: string(stat[open+1 : end])}
	rest := strings.Fields(string(stat[end+1:]))
	if len(rest) < 22 {
		return Process{}, 0, false
	}
	// field N of stat(5) is rest[N-3]
	p.State = rest[0]
	p.PPID, _ = strconv.Atoi(rest[1])
	utime, _ := strconv.ParseUint(rest[11], 10, 64)
	stime, _ := strconv.ParseUint(rest[12], 10, 64)
	p.Threads, _ = strconv.Atoi(rest[17])
	start, _ := strconv.ParseUint(rest[19], 10, 64)
	rss, _ := strconv.ParseUint(rest[21], 10, 64)
	p.RSS = rss * page
	p.Start = btime + int64(start/clkTck)

	if b, err := os.ReadFile(base + "/status"); err == nil {
		for _, line := range strings.Split(string(b), "\n") {
			if strings.HasPrefix(line, "Uid:") {
				if f := strings.Fields(line); len(f) > 1 {
					p.UID, _ = strconv.Atoi(f[1])
				}
				break
			}
		}
	}
	p.Command = commandLine(pid, 400)
	return p, utime + stime, true
}

func commandLine(pid, limit int) string {
	b, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/cmdline")
	if err != nil {
		return ""
	}
	cmd := strings.TrimSpace(strings.ReplaceAll(string(bytes.TrimRight(b, "\x00")), "\x00", " "))
	if len(cmd) > limit {
		cmd = cmd[:limit] + "…"
	}
	return cmd
}

func bootTime() int64 {
	b, err := os.ReadFile("/proc/stat")
	if err != nil {
		return 0
	}
	for line := range strings.SplitSeq(string(b), "\n") {
		if v, ok := strings.CutPrefix(line, "btime "); ok {
			n, _ := strconv.ParseInt(strings.TrimSpace(v), 10, 64)
			return n
		}
	}
	return 0
}

func cpuTimes() (total, idle uint64, cpus int) {
	b, err := os.ReadFile("/proc/stat")
	if err != nil {
		return
	}
	for line := range strings.SplitSeq(string(b), "\n") {
		if strings.HasPrefix(line, "cpu ") {
			for i, v := range strings.Fields(line)[1:] {
				n, _ := strconv.ParseUint(v, 10, 64)
				if i >= 8 { // guest time is already counted in user time
					break
				}
				total += n
				if i == 3 || i == 4 { // idle, iowait
					idle += n
				}
			}
		} else if strings.HasPrefix(line, "cpu") {
			cpus++
		}
	}
	return
}

func meminfo() map[string]uint64 {
	m := map[string]uint64{}
	b, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return m
	}
	for _, line := range strings.Split(string(b), "\n") {
		k, v, ok := strings.Cut(line, ":")
		if !ok {
			continue
		}
		f := strings.Fields(v)
		if len(f) == 0 {
			continue
		}
		n, _ := strconv.ParseUint(f[0], 10, 64)
		m[k] = n * 1024
	}
	return m
}

var signalNames = map[string]bool{"TERM": true, "KILL": true, "HUP": true, "INT": true, "STOP": true, "CONT": true}

func ProcessOwner(pid int) (int, error) {
	b, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/status")
	if err != nil {
		return -1, fmt.Errorf("no such process")
	}
	for _, line := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(line, "Uid:") {
			if f := strings.Fields(line); len(f) > 1 {
				return strconv.Atoi(f[1])
			}
		}
	}
	return -1, fmt.Errorf("no such process")
}

// Signal sends a named signal to pid (never to pid 1 or to process groups).
func Signal(pid int, name string) error {
	if pid <= 1 {
		return fmt.Errorf("refusing to signal pid %d", pid)
	}
	if !signalNames[name] {
		return fmt.Errorf("unknown signal %q", name)
	}
	return sendSignal(pid, name)
}
