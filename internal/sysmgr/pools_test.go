package sysmgr

import (
	"os"
	"path/filepath"
	"testing"
)

func states(p Pool) string {
	s := ""
	for _, d := range p.Devices {
		s += d.Name + "=" + d.State + " "
	}
	return s
}

func TestReadArrays(t *testing.T) {
	member := func(m map[string]string, name, state, slot string) {
		m["md/dev-"+name+"/state"], m["md/dev-"+name+"/slot"] = state, slot
	}
	array := func(level, state, disks, degraded, action, done string) map[string]string {
		return map[string]string{"size": "2048", "md/level": level, "md/array_state": state, "md/raid_disks": disks, "md/degraded": degraded, "md/sync_action": action, "md/sync_completed": done, "md/metadata_version": "1.2"}
	}
	healthy := array("raid1", "clean", "2", "0", "idle", "none")
	member(healthy, "sda1", "in_sync", "0")
	member(healthy, "sdb1", "in_sync,write_mostly", "1")
	member(healthy, "sdc1", "spare", "none")
	gone := array("raid1", "active", "2", "1", "idle", "none")
	member(gone, "sda1", "in_sync", "0")
	faulty := array("raid5", "clean", "3", "1", "idle", "none")
	member(faulty, "sda1", "in_sync", "0")
	member(faulty, "sdb1", "in_sync", "1")
	member(faulty, "sdc1", "faulty", "none")
	rebuild := array("raid1", "clean", "2", "1", "recover", "250 / 1000")
	member(rebuild, "sda1", "in_sync", "0")
	member(rebuild, "sdb1", "spare", "1")
	lost := array("raid5", "clean", "3", "2", "idle", "none")
	member(lost, "sda1", "in_sync", "0")
	inactive := array("", "inactive", "0", "", "", "")
	member(inactive, "sda1", "spare", "none")
	container := array("", "inactive", "0", "", "", "")
	container["md/metadata_version"] = "external:imsm"

	for name, c := range map[string]struct {
		files          map[string]string
		state, devices string
	}{
		"healthy":    {healthy, PoolOK, "sda1=ok sdb1=ok sdc1=spare "},
		"drive gone": {gone, PoolDegraded, "sda1=ok =missing "},
		"faulty":     {faulty, PoolDegraded, "sda1=ok sdb1=ok sdc1=failed "},
		"rebuilding": {rebuild, PoolDegraded, "sda1=ok sdb1=rebuilding "},
		"too many":   {lost, PoolFailed, "sda1=ok =missing =missing "},
		"inactive":   {inactive, PoolFailed, "sda1=spare "},
		"container":  {container, "", ""},
	} {
		dir := t.TempDir()
		for f, text := range c.files {
			p := filepath.Join(dir, "block/md0", f)
			if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(p, []byte(text+"\n"), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		got := readArrays(dir)
		if c.state == "" {
			if len(got) != 0 {
				t.Errorf("%s: %+v", name, got)
			}
			continue
		}
		if len(got) != 1 || got[0].State != c.state || states(got[0]) != c.devices || got[0].Size != 2048*512 {
			t.Errorf("%s: %+v", name, got)
			continue
		}
		if name == "rebuilding" && (got[0].Action != "rebuild" || got[0].Progress == nil || *got[0].Progress != 25) {
			t.Errorf("%s: %+v", name, got[0])
		}
	}
}

func TestParseZpool(t *testing.T) {
	got := parseZpool(`  pool: backup
 state: ONLINE
  scan: scrub repaired 0B in 00:10:00 with 0 errors on Sun Dec 13 00:34:01 2026
config:

	NAME        STATE     READ WRITE CKSUM
	backup      ONLINE       0     0     0
	  sde       ONLINE       0     0     7

errors: 2 data errors, use '-v' for a list

  pool: tank
 state: DEGRADED
status: One or more devices is currently being resilvered.  The pool will
	continue to function, possibly in a degraded state.
action: Wait for the resilver to complete.
  scan: resilver in progress since Wed Dec 23 10:00:00 2026
	1.20T scanned at 1.1G/s, 500G issued at 400M/s, 2.00T total
	250G resilvered, 24.41% done, 01:05:12 to go
config:

	NAME                       STATE     READ WRITE CKSUM
	tank                       DEGRADED     0     0     0
	  raidz1-0                 DEGRADED     0     0     0
	    sda                    ONLINE       0     0     0
	    replacing-1            DEGRADED     0     0     0
	      1234567890123456789  UNAVAIL      0     0     0  was /dev/sdb1
	      sdf                  ONLINE       0     0     0  (resilvering)
	    sdc                    ONLINE       0     0     0
	cache
	  nvme0n1p2                ONLINE       0     0     0
	spares
	  sdg                      AVAIL

errors: No known data errors
`)
	if len(got) != 2 {
		t.Fatalf("%+v", got)
	}
	a, b := got[0], got[1]
	if a.Name != "backup" || a.State != PoolErrors || a.Damaged != 2 || a.Level != "stripe" || a.Devices[0].Errors != 7 || a.Action != "" {
		t.Errorf("%+v", a)
	}
	if b.Name != "tank" || b.State != PoolDegraded || b.Level != "raidz1" || b.Action != "rebuild" || b.Progress == nil || *b.Progress != 24.41 {
		t.Errorf("%+v", b)
	}
	if s := states(b); s != "sda=ok 1234567890123456789=failed sdf=rebuilding sdc=ok nvme0n1p2=ok sdg=spare " {
		t.Error(s)
	}
	if got := parseZpool("no pools available\n"); len(got) != 0 {
		t.Errorf("%+v", got)
	}
}

func TestParseBtrfs(t *testing.T) {
	p, uuid := parseBtrfs(`Label: 'my data'  uuid: 11111111-2222-3333-4444-555555555555
	Total devices 2 FS bytes used 147456
	devid    1 size 209715200 used 88080384 path /dev/sda1
	devid    2 size 209715200 used 88080384 path /dev/sdb1

`)
	if uuid != "11111111-2222-3333-4444-555555555555" || p.Name != "my data" || p.State != PoolOK || p.Size != 2*209715200 || states(p) != "sda1=ok sdb1=ok " {
		t.Errorf("%s %+v", uuid, p)
	}
	addBtrfsErrors(&p, "[/dev/sda1].write_io_errs    0\n[/dev/sdb1].write_io_errs    3\n[/dev/sdb1].corruption_errs  1\n")
	if p.State != PoolErrors || p.Devices[0].Errors != 0 || p.Devices[1].Errors != 4 {
		t.Errorf("%+v", p)
	}
	for name, text := range map[string]string{
		"new": "Label: none  uuid: x\n\tTotal devices 2 FS bytes used 1\n\tdevid    1 size 10 used 1 path /dev/sda1\n\tdevid    2 size 0 used 0 path  MISSING\n",
		"old": "Label: none  uuid: x\n\tTotal devices 2 FS bytes used 1\n\tdevid    1 size 10 used 1 path /dev/sda1\n\t*** Some devices missing\n",
	} {
		if p, _ := parseBtrfs(text); p.State != PoolDegraded || states(p) != "sda1=ok =missing " {
			t.Errorf("%s: %+v", name, p)
		}
	}
}
