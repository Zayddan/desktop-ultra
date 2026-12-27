package sysmgr

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Disks: mounted file systems (space, inodes) and block devices (lsblk).

type Filesystem struct {
	Device     string `json:"device"`
	Mount      string `json:"mount"`
	Type       string `json:"type"`
	ReadOnly   bool   `json:"readOnly"`
	Size       uint64 `json:"size"`
	Used       uint64 `json:"used"`
	Avail      uint64 `json:"avail"`
	Inodes     uint64 `json:"inodes"`
	InodesFree uint64 `json:"inodesFree"`
	System     bool   `json:"system,omitempty"`  // the server needs it
	Network    bool   `json:"network,omitempty"` // on another computer
	Offline    bool   `json:"offline,omitempty"` // ... that doesn't answer
}

// file systems worth showing (not proc, cgroup, tmpfs…)
var realFS = map[string]bool{
	"ext2": true, "ext3": true, "ext4": true, "xfs": true, "btrfs": true, "zfs": true, "f2fs": true,
	"vfat": true, "exfat": true, "ntfs": true, "ntfs3": true, "fuseblk": true, "hfsplus": true,
	"nfs": true, "nfs4": true, "cifs": true, "smb3": true, "fuse.sshfs": true, "overlay": true,
	"9p": true, "virtiofs": true, "iso9660": true, "udf": true, "bcachefs": true,
}

var networkFS = map[string]bool{"nfs": true, "nfs4": true, "cifs": true, "smb3": true, "fuse.sshfs": true}

type networkAnswer struct {
	done chan struct{}
	f    Filesystem
}

var (
	askingMu sync.Mutex
	asking   = map[string]*networkAnswer{}
)

// statNetwork gives up after a moment: when the other computer is off, the
// question can hang for minutes. It isn't asked
// again until it returned: those who ask meanwhile wait for the same answer.
func statNetwork(f Filesystem) Filesystem {
	askingMu.Lock()
	a := asking[f.Mount]
	if a == nil {
		a = &networkAnswer{done: make(chan struct{}), f: f}
		asking[f.Mount] = a
		go func() {
			statfs(&a.f)
			askingMu.Lock()
			delete(asking, f.Mount)
			askingMu.Unlock()
			close(a.done)
		}()
	}
	askingMu.Unlock()
	select {
	case <-a.done:
		f = a.f
		f.Offline = f.Size == 0
	case <-time.After(2 * time.Second):
		f.Offline = true
	}
	return f
}

func unescapeMount(s string) string {
	// mountinfo escapes space, tab, newline and backslash as \ooo
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '\\' && i+3 < len(s) {
			if n, err := strconv.ParseUint(s[i+1:i+4], 8, 8); err == nil {
				b.WriteByte(byte(n))
				i += 3
				continue
			}
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

func Filesystems() ([]Filesystem, error) {
	b, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return nil, err
	}
	var out []Filesystem
	seen := map[string]bool{}
	for _, l := range strings.Split(string(b), "\n") {
		pre, post, ok := strings.Cut(l, " - ")
		if !ok {
			continue
		}
		a, z := strings.Fields(pre), strings.Fields(post)
		if len(a) < 6 || len(z) < 2 {
			continue
		}
		fstype, src, mnt := z[0], unescapeMount(z[1]), unescapeMount(a[4])
		if !realFS[fstype] || (fstype == "overlay" && mnt != "/") {
			continue
		}
		key := a[2] + a[3] // same device and subtree: a bind mount
		if seen[key] {
			continue
		}
		f := Filesystem{Device: src, Mount: mnt, Type: fstype, System: SystemMount(mnt), Network: networkFS[fstype]}
		// a single file mounted in place (containers: /etc/hosts…)
		if f.Network {
			// it can't be, and asking could hang
		} else if st, err := os.Stat(mnt); err == nil && !st.IsDir() {
			continue
		}
		seen[key] = true
		for _, o := range strings.Split(a[5], ",") {
			if o == "ro" {
				f.ReadOnly = true
			}
		}
		if f.Network {
			f = statNetwork(f)
		} else {
			statfs(&f)
		}
		if f.Size == 0 && !f.Offline && fstype != "overlay" {
			continue
		}
		out = append(out, f)
	}
	return out, nil
}

type BlockDev struct {
	Name     string     `json:"name"`
	Path     string     `json:"path"`
	Size     uint64     `json:"size"`
	Type     string     `json:"type"` // disk, part, lvm, crypt, rom, loop…
	Model    string     `json:"model,omitempty"`
	Vendor   string     `json:"vendor,omitempty"`
	Serial   string     `json:"serial,omitempty"`
	Tran     string     `json:"tran,omitempty"` // sata, nvme, usb…
	Rota     bool       `json:"rotational"`
	RM       bool       `json:"removable"`
	RO       bool       `json:"readOnly"`
	FSType   string     `json:"fstype,omitempty"`
	Label    string     `json:"label,omitempty"`
	Mounts   []string   `json:"mounts"`
	Children []BlockDev `json:"children,omitempty"`
}

// lsblk prints 0/1 strings in old versions and booleans in new ones
type flexBool bool

func (f *flexBool) UnmarshalJSON(b []byte) error {
	s := strings.Trim(string(b), `"`)
	*f = flexBool(s == "true" || s == "1")
	return nil
}

type flexStr string

func (f *flexStr) UnmarshalJSON(b []byte) error {
	if string(b) == "null" {
		return nil
	}
	var s string
	if json.Unmarshal(b, &s) != nil {
		s = string(b) // a number
	}
	*f = flexStr(strings.TrimSpace(s))
	return nil
}

type lsblkDev struct {
	Name        flexStr    `json:"name"`
	Path        flexStr    `json:"path"`
	Size        flexStr    `json:"size"`
	Type        flexStr    `json:"type"`
	Model       flexStr    `json:"model"`
	Vendor      flexStr    `json:"vendor"`
	Serial      flexStr    `json:"serial"`
	Tran        flexStr    `json:"tran"`
	Rota        flexBool   `json:"rota"`
	RM          flexBool   `json:"rm"`
	RO          flexBool   `json:"ro"`
	FSType      flexStr    `json:"fstype"`
	Label       flexStr    `json:"label"`
	Mountpoint  flexStr    `json:"mountpoint"`
	Mountpoints []*string  `json:"mountpoints"`
	Children    []lsblkDev `json:"children"`
}

func (d lsblkDev) convert() BlockDev {
	size, _ := strconv.ParseUint(string(d.Size), 10, 64)
	b := BlockDev{
		Name: string(d.Name), Path: string(d.Path), Size: size, Type: string(d.Type),
		Model: string(d.Model), Vendor: string(d.Vendor), Serial: string(d.Serial), Tran: string(d.Tran),
		Rota: bool(d.Rota), RM: bool(d.RM), RO: bool(d.RO), FSType: string(d.FSType), Label: string(d.Label),
		Mounts: []string{},
	}
	if b.Path == "" {
		b.Path = "/dev/" + b.Name
	}
	for _, m := range d.Mountpoints {
		if m != nil && *m != "" {
			b.Mounts = append(b.Mounts, *m)
		}
	}
	if len(b.Mounts) == 0 && d.Mountpoint != "" {
		b.Mounts = append(b.Mounts, string(d.Mountpoint))
	}
	for _, c := range d.Children {
		b.Children = append(b.Children, c.convert())
	}
	return b
}

// BlockDevices lists disks and their partitions (empty without lsblk).
func BlockDevices(ctx context.Context) []BlockDev {
	cols := "NAME,PATH,SIZE,TYPE,MODEL,VENDOR,SERIAL,TRAN,ROTA,RM,RO,FSTYPE,LABEL,"
	var out []byte
	var err error
	for _, last := range []string{"MOUNTPOINTS", "MOUNTPOINT"} { // MOUNTPOINTS: util-linux ≥ 2.37
		cmd := exec.CommandContext(ctx, "lsblk", "-J", "-b", "-o", cols+last)
		cmd.Env = append(os.Environ(), "LC_ALL=C")
		if out, err = cmd.Output(); err == nil {
			break
		}
	}
	if err != nil {
		return []BlockDev{}
	}
	var r struct {
		Blockdevices []lsblkDev `json:"blockdevices"`
	}
	if json.Unmarshal(out, &r) != nil {
		return []BlockDev{}
	}
	list := []BlockDev{}
	for _, d := range r.Blockdevices {
		if d.Type == "loop" && len(d.Children) == 0 && d.Mountpoint == "" && len(d.Mountpoints) == 0 {
			continue // unused loop devices
		}
		if d.Type == "loop" {
			if b := d.convert(); len(b.Mounts) == 0 {
				continue
			}
		}
		list = append(list, d.convert())
	}
	return list
}
