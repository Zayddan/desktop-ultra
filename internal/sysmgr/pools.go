package sysmgr

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Pool is several drives working as one: a Linux RAID array, a ZFS pool or a
// Btrfs file system.
type Pool struct {
	Kind  string `json:"kind"` // raid, zfs, btrfs
	Name  string `json:"name"`
	Mount string `json:"mount,omitempty"` // btrfs
	Level string `json:"level,omitempty"` // raid1, raidz1, mirror, single…
	Size  uint64 `json:"size,omitempty"`
	State string `json:"state"` // ok, errors, degraded, failed
	// work in progress: sync, rebuild, check, reshape
	Action   string       `json:"action,omitempty"`
	Progress *float64     `json:"progress,omitempty"` // %
	Damaged  int64        `json:"damaged,omitempty"`  // ZFS: data it couldn't repair
	Devices  []PoolDevice `json:"devices"`
}

type PoolDevice struct {
	Name   string `json:"name"`  // "" when it is gone
	State  string `json:"state"` // ok, failed, missing, rebuilding, spare, offline
	Errors int64  `json:"errors,omitempty"`
}

const (
	PoolOK       = "ok"
	PoolErrors   = "errors"
	PoolDegraded = "degraded"
	PoolFailed   = "failed"
)

// Arrays reads the Linux RAID arrays (mdadm).
func Arrays() []Pool { return readArrays("/sys") }

// drives an array can lose before its data is gone; RAID 10 depends on which
var spareLoss = map[string]int{"raid4": 1, "raid5": 1, "raid6": 2}

func readArrays(sys string) []Pool {
	var out []Pool
	dirs, _ := filepath.Glob(filepath.Join(sys, "block/md*/md"))
	for _, dir := range dirs {
		state, meta := sysText(dir, "array_state"), sysText(dir, "metadata_version")
		// firmware RAID has a container besides its arrays, never active
		container := strings.HasPrefix(meta, "external:") && !strings.HasPrefix(meta, "external:/")
		if state == "" || state == "clear" || container {
			continue
		}
		p := Pool{Kind: "raid", Name: filepath.Base(filepath.Dir(dir)), Level: sysText(dir, "level"), State: PoolOK, Devices: []PoolDevice{}}
		sectors, _ := strconv.ParseUint(sysText(dir, "../size"), 10, 64)
		p.Size = sectors * 512
		disks, _ := strconv.Atoi(sysText(dir, "raid_disks"))
		degraded, _ := strconv.Atoi(sysText(dir, "degraded"))

		present := 0
		devs, _ := filepath.Glob(filepath.Join(dir, "dev-*"))
		for _, dev := range devs {
			flags := "," + sysText(dev, "state") + ","
			_, err := strconv.Atoi(sysText(dev, "slot"))
			inSlot := err == nil
			d := PoolDevice{Name: strings.TrimPrefix(filepath.Base(dev), "dev-"), State: "ok"}
			d.Errors, _ = strconv.ParseInt(sysText(dev, "errors"), 10, 64)
			switch {
			case strings.Contains(flags, ",faulty,"):
				d.State = "failed"
			case !inSlot:
				d.State = "spare"
			case !strings.Contains(flags, ",in_sync,"):
				d.State = "rebuilding"
			}
			if inSlot || d.State == "failed" {
				present++
			}
			p.Devices = append(p.Devices, d)
		}

		limit, known := spareLoss[p.Level]
		switch {
		case state == "inactive" || state == "broken" || known && degraded > limit:
			p.State = PoolFailed
		case degraded > 0:
			p.State = PoolDegraded
		}
		if state != "inactive" {
			for ; present < disks; present++ {
				p.Devices = append(p.Devices, PoolDevice{State: "missing"})
			}
		}

		p.Action = map[string]string{"resync": "sync", "recover": "rebuild", "check": "check", "repair": "check", "reshape": "reshape"}[sysText(dir, "sync_action")]
		if done, total, ok := strings.Cut(sysText(dir, "sync_completed"), " / "); ok && p.Action != "" {
			a, _ := strconv.ParseFloat(done, 64)
			if b, _ := strconv.ParseFloat(total, 64); b > 0 {
				v := a / b * 100
				p.Progress = &v
			}
		}
		out = append(out, p)
	}
	return out
}

func poolCommand(ctx context.Context, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	out, err := cmd.Output()
	return string(out), err
}

// ZPools asks ZFS for its pools; none when ZFS isn't installed.
func ZPools(ctx context.Context) ([]Pool, error) {
	if _, err := exec.LookPath("zpool"); err != nil {
		return nil, nil
	}
	// installed, but its kernel module isn't loaded: no pool is in use
	if _, err := os.Stat("/dev/zfs"); err != nil {
		return nil, nil
	}
	status, err := poolCommand(ctx, "zpool", "status", "-p")
	if err != nil {
		return nil, err
	}
	pools := parseZpool(status)
	if len(pools) == 0 {
		return nil, nil
	}
	sizes, err := poolCommand(ctx, "zpool", "list", "-Hp", "-o", "name,size")
	if err != nil {
		return nil, err
	}
	for _, l := range strings.Split(sizes, "\n") {
		if name, size, ok := strings.Cut(l, "\t"); ok {
			for i := range pools {
				if pools[i].Name == name {
					pools[i].Size, _ = strconv.ParseUint(strings.TrimSpace(size), 10, 64)
				}
			}
		}
	}
	return pools, nil
}

var (
	zfsDone   = regexp.MustCompile(`([\d.]+)% done`)
	zfsErrors = regexp.MustCompile(`^(\d+) data errors`)
	zfsGroup  = regexp.MustCompile(`^(mirror|raidz\d?|draid\d?|replacing|spare)(:[^-]*)?-\d+$`)
)

func parseZpool(status string) []Pool {
	var out []Pool
	var p *Pool
	section := ""
	class := "" // of the devices being listed: "" for data, or spares, logs…
	for _, line := range strings.Split(status, "\n") {
		if key, v, ok := strings.Cut(strings.TrimSpace(line), ":"); ok && !strings.HasPrefix(line, "\t") {
			v = strings.TrimSpace(v)
			switch key {
			case "pool":
				out = append(out, Pool{Kind: "zfs", Name: v, State: PoolOK, Devices: []PoolDevice{}})
				p, class = &out[len(out)-1], ""
			case "state":
				if p != nil {
					switch v {
					case "ONLINE":
					case "DEGRADED":
						p.State = PoolDegraded
					default:
						p.State = PoolFailed
					}
				}
			case "scan":
				if p != nil && strings.Contains(v, "in progress") {
					p.Action = "check"
					if strings.HasPrefix(v, "resilver") {
						p.Action = "rebuild"
					}
				}
			case "errors":
				if p != nil {
					if m := zfsErrors.FindStringSubmatch(v); m != nil {
						p.Damaged, _ = strconv.ParseInt(m[1], 10, 64)
					}
				}
			}
			section = key
			continue
		}
		if p == nil {
			continue
		}
		if section == "scan" && p.Action != "" {
			if m := zfsDone.FindStringSubmatch(line); m != nil {
				v, _ := strconv.ParseFloat(m[1], 64)
				p.Progress = &v
			}
		}
		f := strings.Fields(line)
		if section != "config" || len(f) == 0 || f[0] == "NAME" {
			continue
		}
		// "\tname" is the pool or a class of devices, deeper lines its devices
		if !strings.HasPrefix(line, "\t ") {
			if class = f[0]; class == p.Name {
				class = ""
			}
			continue
		}
		if len(f) < 2 {
			continue
		}
		if g := zfsGroup.FindStringSubmatch(f[0]); g != nil {
			if class == "" && p.Level == "" {
				p.Level = g[1]
			}
			continue
		}
		if class == "" && p.Level == "" {
			p.Level = "stripe"
		}
		d := PoolDevice{Name: f[0], State: "failed"}
		switch f[1] {
		case "ONLINE":
			d.State = "ok"
		case "AVAIL", "INUSE":
			d.State = "spare"
		case "OFFLINE":
			d.State = "offline"
		}
		if strings.Contains(line, "(resilvering)") {
			d.State = "rebuilding"
		}
		if len(f) >= 5 {
			for _, n := range f[2:5] {
				v, _ := strconv.ParseInt(n, 10, 64)
				d.Errors += v
			}
		}
		p.Devices = append(p.Devices, d)
	}
	for i := range out {
		if out[i].Damaged > 0 {
			out[i].State = worse(out[i].State, PoolErrors)
		}
		out[i].State = worse(out[i].State, deviceState(out[i].Devices))
	}
	return out
}

// deviceState: a device with errors is a problem even if all goes well above.
func deviceState(list []PoolDevice) string {
	for _, d := range list {
		if d.Errors > 0 || d.State == "failed" {
			return PoolErrors
		}
	}
	return PoolOK
}

// worse is the worse of two states.
func worse(a, b string) string {
	rank := map[string]int{PoolOK: 0, PoolErrors: 1, PoolDegraded: 2, PoolFailed: 3}
	if rank[b] > rank[a] {
		return b
	}
	return a
}

// BtrfsPools reads the mounted Btrfs file systems.
func BtrfsPools(ctx context.Context) ([]Pool, error) {
	fss, err := Filesystems()
	if err != nil {
		return nil, err
	}
	var out []Pool
	seen := map[string]bool{}
	for _, f := range fss {
		if f.Type != "btrfs" {
			continue
		}
		if _, err := exec.LookPath("btrfs"); err != nil {
			return nil, nil
		}
		show, err := poolCommand(ctx, "btrfs", "filesystem", "show", "--raw", f.Mount)
		if err != nil {
			return nil, err
		}
		p, uuid := parseBtrfs(show)
		// the same one mounted twice, for its subvolumes
		if uuid == "" || seen[uuid] {
			continue
		}
		seen[uuid] = true
		stats, err := poolCommand(ctx, "btrfs", "device", "stats", f.Mount)
		if err != nil && stats == "" {
			return nil, err
		}
		addBtrfsErrors(&p, stats)
		p.Mount = f.Mount
		if p.Name == "" {
			p.Name = f.Mount
		}
		levels, _ := filepath.Glob(filepath.Join("/sys/fs/btrfs", uuid, "allocation/data/*/total_bytes"))
		if len(levels) > 0 {
			p.Level = filepath.Base(filepath.Dir(levels[0]))
		}
		out = append(out, p)
	}
	return out, nil
}

var (
	btrfsHead  = regexp.MustCompile(`^Label: (?:none|'(.*)')\s+uuid: (\S+)`)
	btrfsTotal = regexp.MustCompile(`^\s*Total devices (\d+)`)
	btrfsDev   = regexp.MustCompile(`^\s*devid\s+\d+ size (\d+) used \d+ path\s*(.*?)\s*(MISSING)?$`)
	btrfsStat  = regexp.MustCompile(`^\[(.*)\]\.\w+\s+(\d+)$`)
)

func parseBtrfs(show string) (Pool, string) {
	p := Pool{Kind: "btrfs", State: PoolOK, Devices: []PoolDevice{}}
	uuid, total := "", 0
	for _, line := range strings.Split(show, "\n") {
		if m := btrfsHead.FindStringSubmatch(line); m != nil {
			p.Name, uuid = m[1], m[2]
		} else if m := btrfsTotal.FindStringSubmatch(line); m != nil {
			total, _ = strconv.Atoi(m[1])
		} else if m := btrfsDev.FindStringSubmatch(line); m != nil {
			size, _ := strconv.ParseUint(m[1], 10, 64)
			p.Size += size
			d := PoolDevice{Name: strings.TrimPrefix(m[2], "/dev/"), State: "ok"}
			if m[3] != "" || m[2] == "" {
				d.State = "missing"
				p.State = PoolDegraded
			}
			p.Devices = append(p.Devices, d)
		}
	}
	// older versions leave the missing ones out
	for len(p.Devices) < total {
		p.Devices = append(p.Devices, PoolDevice{State: "missing"})
		p.State = PoolDegraded
	}
	return p, uuid
}

func addBtrfsErrors(p *Pool, stats string) {
	for _, line := range strings.Split(stats, "\n") {
		m := btrfsStat.FindStringSubmatch(strings.TrimSpace(line))
		if m == nil {
			continue
		}
		n, _ := strconv.ParseInt(m[2], 10, 64)
		for i := range p.Devices {
			if p.Devices[i].Name != "" && p.Devices[i].Name == strings.TrimPrefix(m[1], "/dev/") {
				p.Devices[i].Errors += n
			}
		}
	}
	p.State = worse(p.State, deviceState(p.Devices))
}

// Pools reads every kind. A kind that couldn't be read keeps what before had:
// a command that fails isn't a problem that went away.
func Pools(ctx context.Context, before []Pool) ([]Pool, error) {
	out := append([]Pool{}, Arrays()...)
	zfs, zerr := ZPools(ctx)
	btrfs, berr := BtrfsPools(ctx)
	keep := func(kind string) (list []Pool) {
		for _, p := range before {
			if p.Kind == kind {
				list = append(list, p)
			}
		}
		return list
	}
	if zerr != nil {
		zfs = keep("zfs")
	}
	if berr != nil {
		btrfs = keep("btrfs")
	}
	return append(append(out, zfs...), btrfs...), errors.Join(zerr, berr)
}
