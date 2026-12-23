package sysmgr

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFstab(t *testing.T) {
	path := filepath.Join(t.TempDir(), "fstab")
	const theirs = "# my disks\nUUID=aaaa / ext4 defaults 0 1\nUUID=bbbb /mnt/old ext4 defaults 0 2"
	if err := os.WriteFile(path, []byte(theirs), 0o644); err != nil {
		t.Fatal(err)
	}
	read := func() string {
		b, _ := os.ReadFile(path)
		return string(b)
	}
	e := BootMount{Source: "//nas/My Films", Mount: "/mnt/my films", Type: "cifs", options: "nofail," + fstabMark}
	if err := addBootMount(path, e); err != nil {
		t.Fatal(err)
	}
	want := theirs + "\n" + `//nas/My\040Films /mnt/my\040films cifs nofail,x-desktop-ultra 0 0` + "\n"
	if read() != want {
		t.Fatalf("added:\n%s", read())
	}
	if addBootMount(path, e) == nil || addBootMount(path, BootMount{Source: "x", Mount: "/mnt/old", Type: "ext4", options: fstabMark}) == nil {
		t.Error("the same folder twice")
	}
	if addBootMount(path, BootMount{Source: "x", Mount: "/mnt/a\n/dev/sda / ext4", Type: "ext4", options: fstabMark}) == nil {
		t.Error("a line break passed")
	}
	// only its own lines go away
	if err := removeBootMount(path, "/mnt/old"); err != nil || read() != want {
		t.Errorf("someone else's line: %v\n%s", err, read())
	}
	if err := removeBootMount(path, e.Mount); err != nil || read() != theirs+"\n" {
		t.Errorf("removed: %v\n%s", err, read())
	}
	if b, _ := os.ReadFile(filepath.Join(filepath.Dir(path), filepath.Base(fstabBackup))); string(b) != theirs {
		t.Errorf("backup: %s", b)
	}
}

func TestCheckMountPoint(t *testing.T) {
	for _, p := range []string{"", "mnt/x", "/", "/mnt", "/home", "/etc/x", "/usr/local/data", "/var/lib/x", "/mnt/../etc", "/mnt/x/", "/mnt/a\nb", "/boot"} {
		if CheckMountPoint(p) == nil {
			t.Errorf("%q passed", p)
		}
	}
	if err := CheckMountPoint("/mnt/desktop-ultra-test/new"); err != nil {
		t.Error(err)
	}
	for p, want := range map[string]bool{"/": true, "/home": true, "/boot/efi": true, "/mnt/data": false, "/data": false, "/run/media/ana/USB": false, "/homelab": false} {
		if SystemMount(p) != want {
			t.Errorf("%s: %v", p, !want)
		}
	}
}

func TestShare(t *testing.T) {
	smb := Share{Kind: "smb", Server: "nas.local", Path: "/Films/", User: "ana", Password: "s3cret,x", Mount: "/mnt/desktop-ultra-films", UID: 1000, GID: 1000}
	if err := smb.Check(); err != nil {
		t.Fatal(err)
	}
	e := smb.entry("/cred")
	if e.Source != "//nas.local/Films" || e.Type != "cifs" || !strings.Contains(e.options, "credentials=/cred") || strings.Contains(e.options, "s3cret") {
		t.Errorf("%+v", e)
	}
	nfs := Share{Kind: "nfs", Server: "10.0.0.2", Path: "/export/films", Mount: smb.Mount}
	if err := nfs.Check(); err != nil {
		t.Fatal(err)
	}
	if e := nfs.entry(""); e.Source != "10.0.0.2:/export/films" || e.Type != "nfs" {
		t.Errorf("%+v", e)
	}
	for name, change := range map[string]func(*Share){
		"kind":     func(s *Share) { s.Kind = "ftp" },
		"option":   func(s *Share) { s.Server = "-o" },
		"server":   func(s *Share) { s.Server = "nas/../x" },
		"no share": func(s *Share) { s.Path = "/" },
		"parent":   func(s *Share) { s.Path = "a/../../b" },
		"password": func(s *Share) { s.Password = "a\ndomain=x" },
	} {
		s := smb
		if change(&s); s.Check() == nil {
			t.Errorf("%s passed", name)
		}
	}
	if a, b := credentialsPath("/mnt/a-b"), credentialsPath("/mnt/a/b"); a == b || strings.ContainsAny(credentialsPath("/mnt/a, b"), ", ") {
		t.Errorf("%s %s", a, b)
	}
}
