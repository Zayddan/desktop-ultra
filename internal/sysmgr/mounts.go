package sysmgr

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"desktop-ultra/internal/safefile"
)

// Mounting drives and network shares. Everything here runs as root.

// folders of the system: nothing gets mounted over or under them
var systemDirs = []string{"/bin", "/boot", "/dev", "/etc", "/lib", "/lib32", "/lib64", "/proc", "/root", "/run", "/sbin", "/sys", "/usr"}

// SystemMount: the server needs it, so it can't be unmounted from here.
func SystemMount(mount string) bool {
	if slices.Contains([]string{"/", "/home", "/opt", "/srv", "/tmp", "/var", "/nix"}, mount) || strings.HasPrefix(mount, "/var/") || strings.HasPrefix(mount, "/nix/") {
		return true
	}
	return !strings.HasPrefix(mount, "/run/media/") && underSystem(mount)
}

func underSystem(p string) bool {
	return slices.ContainsFunc(systemDirs, func(d string) bool { return p == d || strings.HasPrefix(p, d+"/") })
}

var (
	ErrMountPoint = errors.New("choose a folder such as /mnt/data, outside the system's own folders")
	ErrMountUsed  = errors.New("this folder isn't empty: its files would be hidden")
	ErrMountTaken = errors.New("something is already mounted in this folder")
	ErrMountSaved = errors.New("another drive or share is already mounted there at startup")
)

// CheckMountPoint: p can receive a drive or a share.
func CheckMountPoint(p string) error {
	if !filepath.IsAbs(p) || filepath.Clean(p) != p || len(p) > 1000 || strings.ContainsFunc(p, func(r rune) bool { return r < 32 || r == 127 }) {
		return ErrMountPoint
	}
	if p == "/mnt" || p == "/media" || SystemMount(p) {
		return ErrMountPoint
	}
	if mountPoints()[p] {
		return ErrMountTaken
	}
	// kept for a drive or a share that isn't there now
	if slices.ContainsFunc(BootMounts(), func(b BootMount) bool { return b.Mount == p }) {
		return ErrMountSaved
	}
	// a link could lead to a folder refused above
	for dir := p; dir != "/"; dir = filepath.Dir(dir) {
		st, err := os.Lstat(dir)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		if !st.IsDir() {
			return ErrMountPoint
		}
	}
	if list, err := os.ReadDir(p); err == nil && len(list) > 0 {
		return ErrMountUsed
	}
	return nil
}

// file systems that hold files; the rest is swap, parts of a RAID…
var driveFS = map[string]bool{"ext2": true, "ext3": true, "ext4": true, "xfs": true, "btrfs": true, "f2fs": true, "vfat": true, "exfat": true, "ntfs": true, "iso9660": true, "udf": true, "hfsplus": true, "bcachefs": true}

type MountDrive struct {
	Device string `json:"device"`
	Mount  string `json:"mount"`
	Boot   bool   `json:"boot"`
	// who owns the files, on file systems that don't say (FAT, exFAT, NTFS)
	UID int `json:"uid"`
	GID int `json:"gid"`
}

func findDevice(list []BlockDev, path, tran string) (dev BlockDev, bus string, ok bool) {
	for _, d := range list {
		t := d.Tran
		if t == "" {
			t = tran
		}
		if d.Path == path {
			return d, t, true
		}
		if dev, bus, ok = findDevice(d.Children, path, t); ok {
			return
		}
	}
	return
}

func driveOptions(d BlockDev, bus string, uid, gid int) (fstype, options string) {
	opts := []string{"defaults"}
	fstype = d.FSType
	switch fstype {
	case "vfat", "exfat", "ntfs":
		opts = append(opts, fmt.Sprintf("uid=%d,gid=%d,umask=022", uid, gid))
	}
	if fstype == "vfat" {
		opts = append(opts, "utf8") // accents in file names
	}
	if fstype == "ntfs" {
		fstype = "ntfs3"
		if hasHelper("mount.ntfs-3g") {
			fstype = "ntfs-3g"
		}
	}
	// a drive that comes from another computer brings no root programs
	if d.RM || bus == "usb" {
		opts = append(opts, "nosuid", "nodev")
	}
	return fstype, strings.Join(opts, ",")
}

// Mount mounts a drive and, with Boot, does it again at every startup.
func Mount(ctx context.Context, m MountDrive) error {
	d, bus, ok := findDevice(BlockDevices(ctx), m.Device, "")
	if !ok {
		return errors.New("this drive is no longer there")
	}
	if len(d.Mounts) > 0 {
		return errors.New("this drive is already mounted")
	}
	if !driveFS[d.FSType] {
		return errors.New("this drive has no file system that can be mounted")
	}
	source := d.Path
	if m.Boot {
		// names such as sdb1 change from one startup to the next
		id, err := driveID(ctx, d.Path)
		if err != nil {
			return err
		}
		source = id
	}
	fstype, opts := driveOptions(d, bus, m.UID, m.GID)
	return mountAndSave(ctx, BootMount{Source: source, Mount: m.Mount, Type: fstype, options: opts + ",nofail,x-systemd.device-timeout=10s"}, m.Boot)
}

func driveID(ctx context.Context, dev string) (string, error) {
	for _, c := range [][]string{{"lsblk", "-ndo", "UUID", dev}, {"blkid", "-o", "value", "-s", "UUID", dev}} {
		out, _ := exec.CommandContext(ctx, c[0], c[1:]...).Output()
		if id := strings.TrimSpace(string(out)); id != "" && !strings.ContainsAny(id, " \n") {
			return "UUID=" + id, nil
		}
	}
	return "", errors.New("this drive has no identifier to find it at startup")
}

// mountAndSave writes to fstab only what was just mounted for real, always
// with nofail: a missing drive or server must not stop the startup.
func mountAndSave(ctx context.Context, e BootMount, boot bool) error {
	if err := CheckMountPoint(e.Mount); err != nil {
		return err
	}
	_, statErr := os.Stat(e.Mount)
	if err := os.MkdirAll(e.Mount, 0o755); err != nil {
		return err
	}
	undo := func() {
		if os.IsNotExist(statErr) {
			os.Remove(e.Mount)
		}
	}
	e.options += "," + fstabMark
	if err := mountCmd(ctx, "mount", "-t", e.Type, "-o", e.options, "--", e.Source, e.Mount); err != nil {
		undo()
		return err
	}
	if !boot {
		return nil
	}
	if err := addBootMount(fstabPath, e); err != nil {
		mountCmd(ctx, "umount", "--", e.Mount)
		undo()
		return err
	}
	reloadUnits(ctx)
	return nil
}

func reloadUnits(ctx context.Context) {
	// systemd turns fstab into units, and only reads it again when told
	exec.CommandContext(ctx, "systemctl", "daemon-reload").Run()
}

func mountCmd(ctx context.Context, name string, args ...string) error {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	out, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		return errors.New("no answer in time")
	}
	if err == nil {
		return nil
	}
	if msg := strings.TrimSpace(string(out)); msg != "" {
		return errors.New(msg)
	}
	return err
}

// MountSaved mounts what fstab has for a folder: a drive plugged back in, a
// share whose server is back.
func MountSaved(ctx context.Context, mount string) error {
	for _, e := range BootMounts() {
		if e.Mount != mount {
			continue
		}
		if e.Mounted {
			return ErrMountTaken
		}
		if err := os.MkdirAll(mount, 0o755); err != nil {
			return err
		}
		return mountCmd(ctx, "mount", "--", mount)
	}
	return errors.New("this folder isn't in /etc/fstab")
}

// BusyPrefix starts the error of an unmount refused because programs, whose
// names follow, have files open there.
const BusyPrefix = "in use by: "

// Unmount unmounts a drive or a share. With forget, it isn't mounted at the
// next startup either, if Desktop Ultra is what added it there.
func Unmount(ctx context.Context, mount string, forget bool) error {
	if SystemMount(mount) {
		return errors.New("the server needs this one")
	}
	fss, err := Filesystems()
	if err != nil {
		return err
	}
	i := slices.IndexFunc(fss, func(f Filesystem) bool { return f.Mount == mount })
	if i < 0 && !forget {
		return errors.New("nothing is mounted there")
	}
	if i >= 0 {
		args := []string{"--", mount}
		if fss[i].Offline {
			// a server that's gone never answers: let go of it anyway
			args = append([]string{"-l"}, args...)
		}
		if err := mountCmd(ctx, "umount", args...); err != nil {
			if strings.Contains(err.Error(), "busy") {
				if names := usedBy(mount); len(names) > 0 {
					return errors.New(BusyPrefix + strings.Join(names, ", "))
				}
			}
			return err
		}
	}
	if !forget {
		return nil
	}
	ours := slices.ContainsFunc(BootMounts(), func(b BootMount) bool { return b.Mount == mount && b.Ours })
	if err := forgetBoot(ctx, mount); err != nil {
		return err
	}
	if ours {
		os.Remove(mount) // only when empty
	}
	return nil
}

func forgetBoot(ctx context.Context, mount string) error {
	if err := removeBootMount(fstabPath, mount); err != nil {
		return err
	}
	os.Remove(credentialsPath(mount))
	reloadUnits(ctx)
	return nil
}

// SetBoot says whether a drive mounted now is mounted at startup too.
func SetBoot(ctx context.Context, mount string, on bool, uid, gid int) error {
	if !on {
		return forgetBoot(ctx, mount)
	}
	if SystemMount(mount) {
		return errors.New("the server needs this one")
	}
	var find func([]BlockDev, string) (BlockDev, string, bool)
	find = func(list []BlockDev, tran string) (BlockDev, string, bool) {
		for _, d := range list {
			t := d.Tran
			if t == "" {
				t = tran
			}
			if slices.Contains(d.Mounts, mount) {
				return d, t, true
			}
			if c, ct, ok := find(d.Children, t); ok {
				return c, ct, true
			}
		}
		return BlockDev{}, "", false
	}
	d, bus, ok := find(BlockDevices(ctx), "")
	if !ok || !driveFS[d.FSType] {
		return errors.New("only a drive of this server can be mounted at startup from here")
	}
	id, err := driveID(ctx, d.Path)
	if err != nil {
		return err
	}
	fstype, opts := driveOptions(d, bus, uid, gid)
	if err := addBootMount(fstabPath, BootMount{Source: id, Mount: mount, Type: fstype, options: opts + ",nofail,x-systemd.device-timeout=10s," + fstabMark}); err != nil {
		return err
	}
	reloadUnits(ctx)
	return nil
}

func usedBy(mount string) []string {
	var names []string
	procs, _ := filepath.Glob("/proc/[0-9]*")
	for _, p := range procs {
		links, _ := filepath.Glob(p + "/fd/*")
		links = append(links, p+"/cwd", p+"/root", p+"/exe")
		for _, l := range links {
			to, err := os.Readlink(l)
			if err != nil || to != mount && !strings.HasPrefix(to, mount+"/") {
				continue
			}
			if name := sysText(p, "comm"); name != "" && !slices.Contains(names, name) {
				names = append(names, name)
			}
			break
		}
	}
	return names
}

// ---------- network shares ----------

type Share struct {
	Kind     string `json:"kind"` // smb, nfs
	Server   string `json:"server"`
	Path     string `json:"path"` // the share's name, or the folder NFS exports
	User     string `json:"user"`
	Password string `json:"password"`
	Mount    string `json:"mount"`
	Boot     bool   `json:"boot"`
	UID      int    `json:"uid"`
	GID      int    `json:"gid"`
}

var serverRe = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9._-]{0,252}[A-Za-z0-9])?$`)

var ErrShareHelper = errors.New("the programs for this kind of share aren't installed")

func hasHelper(name string) bool {
	for _, dir := range []string{"/sbin", "/usr/sbin", "/usr/bin"} {
		if _, err := os.Stat(filepath.Join(dir, name)); err == nil {
			return true
		}
	}
	return false
}

// ShareHelpers: the package each kind of share still needs, "" when it's ready.
func ShareHelpers() map[string]string {
	need := map[string]string{"smb": "", "nfs": ""}
	if !hasHelper("mount.cifs") {
		need["smb"] = "cifs-utils"
	}
	if !hasHelper("mount.nfs") {
		need["nfs"] = "nfs-utils"
		if _, err := exec.LookPath("apt-get"); err == nil {
			need["nfs"] = "nfs-common"
		}
	}
	return need
}

func (s Share) Source() string {
	if s.Kind == "nfs" {
		return s.Server + ":" + s.Path
	}
	return "//" + s.Server + "/" + strings.Trim(s.Path, "/")
}

func (s Share) Check() error {
	bad := func(v string) bool {
		return len(v) > 500 || strings.ContainsFunc(v, func(r rune) bool { return r < 32 || r == 127 })
	}
	if s.Kind != "smb" && s.Kind != "nfs" {
		return errors.New("unknown kind of share")
	}
	if !serverRe.MatchString(s.Server) {
		return errors.New("the server's name or address isn't valid")
	}
	if strings.Trim(s.Path, "/") == "" && s.Kind == "smb" || s.Kind == "nfs" && !strings.HasPrefix(s.Path, "/") ||
		bad(s.Path) || slices.Contains(strings.Split(s.Path, "/"), "..") || strings.Contains(s.Path, `\`) {
		return errors.New("the share's name isn't valid")
	}
	if bad(s.User) || bad(s.Password) {
		return errors.New("the username or the password isn't valid")
	}
	return CheckMountPoint(s.Mount)
}

const credentialsDir = "/etc/desktop-ultra/shares"

func credentialsPath(mount string) string {
	// a comma would end the option in fstab
	name := regexp.MustCompile(`[^A-Za-z0-9]+`).ReplaceAllString(strings.Trim(mount, "/"), "-")
	return filepath.Join(credentialsDir, name[:min(len(name), 60)]+"-"+strconv.FormatUint(uint64(hash32(mount)), 16))
}

// hash32 (FNV-1a) keeps /mnt/a-b and /mnt/a/b apart.
func hash32(s string) uint32 {
	h := uint32(2166136261)
	for i := 0; i < len(s); i++ {
		h = (h ^ uint32(s[i])) * 16777619
	}
	return h
}

func (s Share) entry(credentials string) BootMount {
	e := BootMount{Source: s.Source(), Mount: s.Mount, Type: "nfs"}
	opts := []string{"nosuid", "nodev", "_netdev", "nofail", "x-systemd.mount-timeout=30s"}
	if s.Kind == "nfs" {
		opts = append(opts, "retry=0")
	} else {
		e.Type = "cifs"
		opts = append(opts, fmt.Sprintf("uid=%d,gid=%d,file_mode=0644,dir_mode=0755,iocharset=utf8", s.UID, s.GID))
		if s.User == "" {
			opts = append(opts, "guest")
		} else {
			opts = append(opts, "credentials="+credentials)
		}
	}
	e.options = strings.Join(opts, ",")
	return e
}

// ConnectShare mounts a network share. The password goes to a file only root
// reads: fstab and the list of processes are open to everyone.
func ConnectShare(ctx context.Context, s Share) error {
	if err := s.Check(); err != nil {
		return err
	}
	if ShareHelpers()[s.Kind] != "" {
		return ErrShareHelper
	}
	ctx, cancel := context.WithTimeout(ctx, 60*time.Second)
	defer cancel()
	cred := credentialsPath(s.Mount)
	withLogin := s.Kind == "smb" && s.User != ""
	if withLogin {
		if err := os.MkdirAll(credentialsDir, 0o700); err != nil {
			return err
		}
		if err := safefile.Write(cred, []byte("username="+s.User+"\npassword="+s.Password+"\n"), 0o600); err != nil {
			return err
		}
	}
	err := mountAndSave(ctx, s.entry(cred), s.Boot)
	if withLogin && (err != nil || !s.Boot) {
		os.Remove(cred)
	}
	return err
}
