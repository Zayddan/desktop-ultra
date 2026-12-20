package apps

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func write(t *testing.T, dir, name, body string) {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
}

func app(t *testing.T, manifest string) string {
	t.Helper()
	dir := t.TempDir()
	write(t, dir, "manifest.json", manifest)
	write(t, dir, "index.html", "<p>hi</p>")
	write(t, dir, "run.sh", "#!/bin/sh\n")
	write(t, dir, "icon.svg", "<svg/>")
	return dir
}

func TestValidate(t *testing.T) {
	cases := []struct {
		name, manifest, err string
	}{
		{"ok", `{"id":"com.example.ok","name":"Ok","version":"1.0.0","app":{"entry":"index.html"},"icon":"icon.svg","opens":[{"extensions":[".TXT"]}]}`, ""},
		{"bad id", `{"id":"Example","name":"X","version":"1.0.0","app":{"entry":"index.html"}}`, "id:"},
		{"bad version", `{"id":"com.example.x","name":"X","version":"one","app":{"entry":"index.html"}}`, "version:"},
		{"no app", `{"id":"com.example.x","name":"X","version":"1.0.0"}`, "app:"},
		{"missing entry", `{"id":"com.example.x","name":"X","version":"1.0.0","app":{"entry":"nope.html"}}`, "app.entry"},
		{"escaping entry", `{"id":"com.example.x","name":"X","version":"1.0.0","app":{"entry":"../index.html"}}`, "app.entry"},
		{"unknown permission", `{"id":"com.example.x","name":"X","version":"1.0.0","app":{"entry":"index.html"},"permissions":["root"]}`, "unknown"},
		{"http homepage", `{"id":"com.example.x","name":"X","version":"1.0.0","app":{"entry":"index.html"},"homepage":"http://x"}`, "homepage"},
		{"unknown field", `{"id":"com.example.x","name":"X","version":"1.0.0","app":{"entry":"index.html"},"sudo":true}`, "unknown field"},
		{"backend script", `{"id":"com.example.x","name":"X","version":"1.0.0","app":{"entry":"index.html"},"backend":{"command":["./run.sh"]}}`, ""},
		{"widget", `{"id":"com.example.x","name":"X","version":"1.0.0","app":{"entry":"index.html"},"widgets":[{"id":"status","name":"Status","entry":"index.html"}]}`, ""},
		{"widget bad size", `{"id":"com.example.x","name":"X","version":"1.0.0","app":{"entry":"index.html"},"widgets":[{"id":"s","name":"S","entry":"index.html","sizes":["huge"]}]}`, "unknown size"},
		{"widget repeated", `{"id":"com.example.x","name":"X","version":"1.0.0","app":{"entry":"index.html"},"widgets":[{"id":"s","name":"S","entry":"index.html"},{"id":"s","name":"T","entry":"index.html"}]}`, "repeated"},
		{"widget missing entry", `{"id":"com.example.x","name":"X","version":"1.0.0","app":{"entry":"index.html"},"widgets":[{"id":"s","name":"S","entry":"w.html"}]}`, "widgets.s.entry"},
		{"missing backend", `{"id":"com.example.x","name":"X","version":"1.0.0","app":{"entry":"index.html"},"backend":{"command":["./gone.sh"]}}`, "backend.command"},
	}
	for _, c := range cases {
		m, err := Load(app(t, c.manifest))
		switch {
		case c.err == "" && err != nil:
			t.Errorf("%s: unexpected error %v", c.name, err)
		case c.err != "" && (err == nil || !strings.Contains(err.Error(), c.err)):
			t.Errorf("%s: error %v, want %q", c.name, err, c.err)
		}
		if c.name == "ok" && m.Opens[0].Extensions[0] != "txt" {
			t.Errorf("extensions not normalized: %v", m.Opens[0].Extensions)
		}
		if c.name == "widget" && strings.Join(m.Widgets[0].Sizes, ",") != "small,medium" {
			t.Errorf("default widget sizes: %v", m.Widgets[0].Sizes)
		}
		if c.name == "backend script" && (len(m.Permissions) != 1 || m.Permissions[0] != "backend") {
			t.Errorf("backend permission not added: %v", m.Permissions)
		}
	}
}

func tarGz(t *testing.T, entries ...tar.Header) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for _, h := range entries {
		h.Size = int64(len(h.Linkname))
		if h.Typeflag != tar.TypeReg {
			h.Size = 0
		}
		h.Mode = 0o644
		if err := tw.WriteHeader(&h); err != nil {
			t.Fatal(err)
		}
		if h.Typeflag == tar.TypeReg {
			tw.Write([]byte(h.Linkname))
		}
	}
	tw.Close()
	gz.Close()
	return &buf
}

func TestExtractRefusesEscapes(t *testing.T) {
	bad := map[string]tar.Header{
		"dotdot":   {Name: "../evil", Typeflag: tar.TypeReg},
		"absolute": {Name: "/etc/evil", Typeflag: tar.TypeReg},
		"symlink":  {Name: "link", Typeflag: tar.TypeSymlink, Linkname: "/etc/passwd"},
		"hardlink": {Name: "hard", Typeflag: tar.TypeLink, Linkname: "/etc/passwd"},
		"device":   {Name: "dev", Typeflag: tar.TypeChar},
	}
	for name, h := range bad {
		dest := t.TempDir()
		if err := ExtractTarGz(tarGz(t, h), dest); err == nil {
			t.Errorf("%s: extracted, want an error", name)
		}
	}
	dest := t.TempDir()
	// Linkname carries the body of regular files in tarGz
	if err := ExtractTarGz(tarGz(t, tar.Header{Name: "p/", Typeflag: tar.TypeDir}, tar.Header{Name: "p/a.txt", Typeflag: tar.TypeReg, Linkname: "hello"}), dest); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(filepath.Join(dest, "p", "a.txt")); string(b) != "hello" {
		t.Errorf("content %q", b)
	}
	if Root(dest) != filepath.Join(dest, "p") {
		t.Errorf("Root = %s", Root(dest))
	}
	if ExtractTarGz(strings.NewReader("not gzip"), t.TempDir()) == nil {
		t.Error("garbage accepted")
	}
}

func TestScaffoldPackInstall(t *testing.T) {
	work := t.TempDir()
	src := filepath.Join(work, "src")
	if err := Scaffold(src, "com.example.notes", "Notes", false); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(src); err != nil {
		t.Fatalf("scaffold does not validate: %v", err)
	}
	archive, sum, entry, err := Pack(src, work)
	if err != nil {
		t.Fatal(err)
	}
	if entry.ID != "com.example.notes" || entry.SHA256 != sum || len(sum) != 64 {
		t.Errorf("entry %+v sum %s", entry, sum)
	}
	// deterministic: packing again gives the same bytes
	if _, sum2, _, err := Pack(src, t.TempDir()); err != nil || sum2 != sum {
		t.Errorf("pack is not reproducible: %s vs %s (%v)", sum, sum2, err)
	}

	f, err := os.Open(archive)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	unpacked := filepath.Join(work, "unpacked")
	if err := ExtractTarGz(f, unpacked); err != nil {
		t.Fatal(err)
	}
	root := Root(unpacked)
	if _, err := Load(root); err != nil {
		t.Fatalf("packed app does not validate: %v", err)
	}

	apps := filepath.Join(work, "apps")
	if err := Install(root, apps, "com.example.notes"); err != nil {
		t.Fatal(err)
	}
	// reinstalling replaces it in place
	if err := Install(root, apps, "com.example.notes"); err != nil {
		t.Fatal(err)
	}
	ok, bad := scan(apps, "user")
	if len(ok) != 1 || len(bad) != 0 || ok[0].ID != "com.example.notes" {
		t.Fatalf("scan: %+v %+v", ok, bad)
	}
	left, _ := os.ReadDir(apps)
	if len(left) != 1 {
		t.Errorf("leftover staging folders: %v", left)
	}
	if err := Remove(apps, "com.example.notes"); err != nil {
		t.Fatal(err)
	}
	if ok, _ := scan(apps, "user"); len(ok) != 0 {
		t.Error("still listed after Remove")
	}
	if Install(root, apps, "com.example.other") == nil {
		t.Error("installed under an id that is not its own")
	}
}

func TestRevocations(t *testing.T) {
	list, err := ParseRevocations([]byte(`{"apps": [], "revoked": [
		{"id": "com.example.bad", "reason": "steals data"},
		{"id": "com.example.old", "versions": ["1.0.0"], "reason": "broken"},
		{"id": "../nope", "reason": "invalid id"}
	]}`))
	if err != nil || len(list) != 2 {
		t.Fatalf("parse: %v %v", list, err)
	}
	cases := []struct {
		id, version string
		want        bool
	}{
		{"com.example.bad", "9.9.9", true},
		{"com.example.old", "1.0.0", true},
		{"com.example.old", "1.0.1", false},
		{"com.example.good", "1.0.0", false},
	}
	for _, c := range cases {
		if got := FindRevocation(list, c.id, c.version) != nil; got != c.want {
			t.Errorf("%s %s: revoked=%v, want %v", c.id, c.version, got, c.want)
		}
	}
	home := t.TempDir()
	if err := SaveRevocations(home, list); err != nil {
		t.Fatal(err)
	}
	if got := LoadRevocations(home); len(got) != 2 || got[1].Versions[0] != "1.0.0" {
		t.Fatalf("load: %v", got)
	}
}

func TestGithubHomepage(t *testing.T) {
	for in, want := range map[string]string{
		"https://github.com/alice/notes":      "alice/notes",
		"https://github.com/alice/notes.git":  "alice/notes",
		"https://github.com/alice/my.app/":    "alice/my.app",
		"https://example.com/alice/notes":     "",
		"https://github.com/alice/notes/tree": "",
	} {
		got := ""
		if m := githubRE.FindStringSubmatch(in); m != nil {
			got = m[1] + "/" + m[2]
		}
		if got != want {
			t.Errorf("%s: %q, want %q", in, got, want)
		}
	}
}
