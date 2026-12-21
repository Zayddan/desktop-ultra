package worker

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func call(t *testing.T, h func(w *httptest.ResponseRecorder), want int) entry {
	t.Helper()
	w := httptest.NewRecorder()
	h(w)
	if w.Code != want {
		t.Fatalf("status %d, want %d: %s", w.Code, want, w.Body)
	}
	var e entry
	json.Unmarshal(w.Body.Bytes(), &e)
	return e
}

func compress(t *testing.T, want int, paths ...string) entry {
	b, _ := json.Marshal(map[string]any{"paths": paths})
	return call(t, func(w *httptest.ResponseRecorder) {
		(&handler{}).fsCompress(w, httptest.NewRequest("POST", "/api/fs/compress", bytes.NewReader(b)))
	}, want)
}

func extract(t *testing.T, want int, p string) entry {
	b, _ := json.Marshal(map[string]any{"path": p})
	return call(t, func(w *httptest.ResponseRecorder) {
		(&handler{}).fsExtract(w, httptest.NewRequest("POST", "/api/fs/extract", bytes.NewReader(b)))
	}, want)
}

func readFile(t *testing.T, p string) string {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestCompressExtract(t *testing.T) {
	dir := t.TempDir()
	site := filepath.Join(dir, "site")
	os.MkdirAll(filepath.Join(site, "css"), 0o755)
	os.WriteFile(filepath.Join(site, "index.html"), []byte("<h1>hi</h1>"), 0o644)
	os.WriteFile(filepath.Join(site, "css", "a.css"), []byte("a{}"), 0o644)
	os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("notes"), 0o644)

	one := compress(t, 200, site)
	if one.Name != "site.zip" {
		t.Fatalf("one item: %q, want site.zip", one.Name)
	}
	if again := compress(t, 200, site); again.Name != "site (2).zip" {
		t.Errorf("again: %q, want site (2).zip", again.Name)
	}
	many := compress(t, 200, site, filepath.Join(dir, "notes.txt"))
	if many.Name != "Archive.zip" {
		t.Errorf("two items: %q, want Archive.zip", many.Name)
	}

	// one folder inside: it comes out as it is, next to the original
	got := extract(t, 200, one.Path)
	if got.Name != "site 2" && got.Name != "site (2)" {
		t.Fatalf("extracted %q", got.Name)
	}
	if s := readFile(t, filepath.Join(got.Path, "css", "a.css")); s != "a{}" {
		t.Errorf("a.css = %q", s)
	}
	// several items: a folder named after the archive holds them
	got = extract(t, 200, many.Path)
	if got.Name != "Archive" {
		t.Fatalf("extracted %q, want Archive", got.Name)
	}
	if s := readFile(t, filepath.Join(got.Path, "notes.txt")); s != "notes" {
		t.Errorf("notes.txt = %q", s)
	}
	if s := readFile(t, filepath.Join(got.Path, "site", "index.html")); s != "<h1>hi</h1>" {
		t.Errorf("index.html = %q", s)
	}
	// no work folder left behind
	des, _ := os.ReadDir(dir)
	for _, de := range des {
		if strings.HasPrefix(de.Name(), ".") {
			t.Errorf("left %s", de.Name())
		}
	}
}

func TestExtractTarGz(t *testing.T) {
	dir := t.TempDir()
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	tw := tar.NewWriter(zw)
	tw.WriteHeader(&tar.Header{Name: "pkg/", Typeflag: tar.TypeDir, Mode: 0o755})
	tw.WriteHeader(&tar.Header{Name: "pkg/run.sh", Typeflag: tar.TypeReg, Mode: 0o755, Size: 4})
	tw.Write([]byte("echo"))
	tw.WriteHeader(&tar.Header{Name: "pkg/latest", Typeflag: tar.TypeSymlink, Linkname: "run.sh"})
	tw.Close()
	zw.Close()
	p := filepath.Join(dir, "pkg-1.0.tar.gz")
	os.WriteFile(p, buf.Bytes(), 0o644)

	got := extract(t, 200, p)
	if got.Name != "pkg" {
		t.Fatalf("extracted %q, want pkg", got.Name)
	}
	st, err := os.Stat(filepath.Join(got.Path, "run.sh"))
	if err != nil || st.Mode().Perm()&0o100 == 0 {
		t.Errorf("run.sh: %v %v", st, err)
	}
	if target, _ := os.Readlink(filepath.Join(got.Path, "latest")); target != "run.sh" {
		t.Errorf("latest -> %q", target)
	}
}

func TestExtractRefusesEscapes(t *testing.T) {
	dir := t.TempDir()
	outside := filepath.Join(dir, "outside")
	os.Mkdir(outside, 0o755)

	// a link to a folder outside, then a file written through it
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	tw.WriteHeader(&tar.Header{Name: "evil", Typeflag: tar.TypeSymlink, Linkname: outside})
	tw.WriteHeader(&tar.Header{Name: "evil/owned", Typeflag: tar.TypeReg, Mode: 0o644, Size: 2})
	tw.Write([]byte("hi"))
	tw.Close()
	p := filepath.Join(dir, "link.tar")
	os.WriteFile(p, buf.Bytes(), 0o644)
	w := httptest.NewRecorder()
	b, _ := json.Marshal(map[string]any{"path": p})
	(&handler{}).fsExtract(w, httptest.NewRequest("POST", "/", bytes.NewReader(b)))
	if _, err := os.Stat(filepath.Join(outside, "owned")); err == nil {
		t.Fatal("wrote through a link")
	}

	// a member named ../
	buf.Reset()
	zw := zip.NewWriter(&buf)
	f, _ := zw.Create("../escaped.txt")
	f.Write([]byte("x"))
	zw.Close()
	p = filepath.Join(outside, "up.zip")
	os.WriteFile(p, buf.Bytes(), 0o644)
	extract(t, 400, p)
	if _, err := os.Stat(filepath.Join(dir, "escaped.txt")); err == nil {
		t.Fatal("wrote outside")
	}
}

func TestArchiveKind(t *testing.T) {
	for name, want := range map[string][2]string{
		"a.zip": {"zip", "a"}, "a.ZIP": {"zip", "a"}, "a.tar.gz": {"tgz", "a"}, "a.tgz": {"tgz", "a"},
		"a.tar.xz": {"tsys", "a"}, "a.tar": {"tar", "a"}, "log.gz": {"gz", "log"}, "a.txt": {"", ""}, ".zip": {"", ""},
	} {
		if k, b := archiveKind(name); k != want[0] || b != want[1] {
			t.Errorf("%s: %q %q, want %v", name, k, b, want)
		}
	}
}
