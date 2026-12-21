package sysmgr

import (
	"bufio"
	"os"
	"strconv"
	"strings"
)

// Counters are the system's running totals; two readings apart give rates.
type Counters struct {
	CPUTotal, CPUIdle   uint64
	MemTotal, MemUsed   uint64
	Load1               float64
	NetRx, NetTx        uint64
	DiskRead, DiskWrite uint64
}

func ReadCounters() Counters {
	var c Counters
	c.CPUTotal, c.CPUIdle, _ = cpuTimes()
	mem := meminfo()
	c.MemTotal = mem["MemTotal"]
	if avail, ok := mem["MemAvailable"]; ok && c.MemTotal >= avail {
		c.MemUsed = c.MemTotal - avail
	}
	if b, err := os.ReadFile("/proc/loadavg"); err == nil {
		if f := strings.Fields(string(b)); len(f) > 0 {
			c.Load1, _ = strconv.ParseFloat(f[0], 64)
		}
	}
	c.NetRx, c.NetTx = netBytes()
	c.DiskRead, c.DiskWrite = diskBytes()
	return c
}

// netBytes counts the physical interfaces: virtual ones (bridges, veth,
// tunnels) carry the same traffic again. In a container every interface is
// virtual, so then all but loopback and Docker's own are counted.
func netBytes() (rx, tx uint64) {
	b, err := os.ReadFile("/proc/net/dev")
	if err != nil {
		return
	}
	type iface struct {
		name   string
		rx, tx uint64
	}
	var all []iface
	for _, l := range strings.Split(string(b), "\n") {
		name, rest, ok := strings.Cut(l, ":")
		if !ok {
			continue
		}
		f := strings.Fields(rest)
		if len(f) < 9 {
			continue
		}
		r, _ := strconv.ParseUint(f[0], 10, 64)
		t, _ := strconv.ParseUint(f[8], 10, 64)
		all = append(all, iface{strings.TrimSpace(name), r, t})
	}
	physical := false
	for _, i := range all {
		if !exists("/sys/devices/virtual/net/" + i.name) {
			physical = true
			rx, tx = rx+i.rx, tx+i.tx
		}
	}
	if physical {
		return
	}
	for _, i := range all {
		if i.name == "lo" || strings.HasPrefix(i.name, "docker") || strings.HasPrefix(i.name, "veth") || strings.HasPrefix(i.name, "br-") {
			continue
		}
		rx, tx = rx+i.rx, tx+i.tx
	}
	return
}

// diskBytes counts whole disks only: partitions, LVM and RAID devices are
// the same reads and writes again.
func diskBytes() (read, write uint64) {
	f, err := os.Open("/proc/diskstats")
	if err != nil {
		return
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fs := strings.Fields(sc.Text())
		if len(fs) < 10 {
			continue
		}
		name := fs[2]
		if !exists("/sys/block/"+name) || skipDisk(name) {
			continue
		}
		r, _ := strconv.ParseUint(fs[5], 10, 64)
		w, _ := strconv.ParseUint(fs[9], 10, 64)
		read, write = read+r*512, write+w*512
	}
	return
}

func skipDisk(name string) bool {
	for _, p := range []string{"loop", "ram", "zram", "dm-", "md", "sr", "nbd", "fd"} {
		if strings.HasPrefix(name, p) {
			return true
		}
	}
	return false
}
