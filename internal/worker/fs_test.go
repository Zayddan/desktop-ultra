package worker

import (
	"bytes"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestIsText(t *testing.T) {
	long := bytes.Repeat([]byte("é"), 40<<10) // 80 KiB, sample cuts a rune
	cases := []struct {
		name string
		in   []byte
		want bool
	}{
		{"ascii", []byte("hello\n"), true},
		{"utf8", []byte("héllo wörld ✓"), true},
		{"empty", nil, true},
		{"nul", []byte("a\x00b"), false},
		{"latin1", []byte{'c', 'a', 'f', 0xE9}, false},
		{"long utf8 cut mid-rune", long, true},
	}
	for _, c := range cases {
		if got := isText(c.in); got != c.want {
			t.Errorf("%s: isText = %v, want %v", c.name, got, c.want)
		}
	}
}

func TestNumbered(t *testing.T) {
	cases := map[string]string{
		"a.txt":    "a (2).txt",
		".bashrc":  ".bashrc (2)",
		"archive":  "archive (2)",
		"x.tar.gz": "x.tar (2).gz",
	}
	for in, want := range cases {
		if got := numbered(in, 2); got != want {
			t.Errorf("numbered(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestRealPath(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("links need privileges on Windows")
	}
	root, _ := filepath.EvalSymlinks(t.TempDir())
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	granted, secret := filepath.Join(root, "granted"), filepath.Join(root, "secret")
	must(os.MkdirAll(filepath.Join(granted, "sub"), 0o755))
	must(os.MkdirAll(secret, 0o755))
	must(os.Symlink(secret, filepath.Join(granted, "out"))) // leads outside
	must(os.Symlink("sub", filepath.Join(granted, "in")))   // stays inside
	must(os.Symlink("/nonexistent/x", filepath.Join(granted, "dangling")))
	for in, want := range map[string]string{
		granted + "/sub/a.txt":       granted + "/sub/a.txt",
		granted + "/out/key":         secret + "/key",
		granted + "/in/new/file.txt": granted + "/sub/new/file.txt",
		granted:                      granted,
	} {
		got, err := realPath(in)
		if err != nil || got != want {
			t.Errorf("%s: %q %v, want %q", in, got, err, want)
		}
	}
	if _, err := realPath(granted + "/dangling"); err == nil {
		t.Error("a dangling link was accepted")
	}
}

func TestWriteIfMatch(t *testing.T) {
	h := &handler{}
	p := filepath.Join(t.TempDir(), "notes.txt")
	os.WriteFile(p, []byte("v1"), 0o644)
	put := func(body, ifMatch string) *httptest.ResponseRecorder {
		r := httptest.NewRequest("PUT", "/api/fs/write?path="+url.QueryEscape(p), strings.NewReader(body))
		if ifMatch != "" {
			r.Header.Set("If-Match", ifMatch)
		}
		w := httptest.NewRecorder()
		h.fsWrite(w, r)
		return w
	}

	read := httptest.NewRecorder()
	h.fsRead(read, httptest.NewRequest("GET", "/api/fs/read?path="+url.QueryEscape(p), nil))
	v1 := read.Header().Get("ETag")

	w := put("mine", v1)
	if w.Code != 200 {
		t.Fatalf("save at the read version: %d %s", w.Code, w.Body)
	}
	v2 := w.Header().Get("ETag")
	if v2 == "" || v2 == v1 {
		t.Fatalf("new version = %q, after %q", v2, v1)
	}

	os.WriteFile(p, []byte("theirs"), 0o644)
	if w := put("mine again", v2); w.Code != 412 || !strings.Contains(w.Body.String(), `"changed"`) {
		t.Fatalf("save over a change: %d %s", w.Code, w.Body)
	}
	if b, _ := os.ReadFile(p); string(b) != "theirs" {
		t.Fatalf("refused save still wrote: %q", b)
	}

	os.Remove(p)
	if w := put("mine again", v2); w.Code != 412 || !strings.Contains(w.Body.String(), `"deleted"`) {
		t.Fatalf("save over a deletion: %d %s", w.Code, w.Body)
	}

	if w := put("forced", ""); w.Code != 200 {
		t.Fatalf("save without If-Match: %d", w.Code)
	}
	if b, _ := os.ReadFile(p); string(b) != "forced" {
		t.Fatalf("file = %q", b)
	}
}

func TestLinkEntry(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks need privileges on Windows")
	}
	dir := t.TempDir()
	os.Mkdir(filepath.Join(dir, "photos"), 0o755)
	os.Symlink("photos", filepath.Join(dir, "alias"))
	os.Symlink(filepath.Join(dir, "gone"), filepath.Join(dir, "broken"))

	e := makeEntry(dir, "alias")
	if !e.Link || !e.Dir || e.Broken || e.Target != filepath.Join(dir, "photos") {
		t.Errorf("alias: %+v", e)
	}
	e = makeEntry(dir, "broken")
	if !e.Link || !e.Broken || e.Target != filepath.Join(dir, "gone") {
		t.Errorf("broken: %+v", e)
	}
}
