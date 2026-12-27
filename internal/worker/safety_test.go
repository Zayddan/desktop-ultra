//go:build linux

package worker

import (
	"encoding/json"
	"errors"
	"io"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestWriteKeepsFileWhenCut(t *testing.T) {
	p := filepath.Join(t.TempDir(), "notes.txt")
	os.WriteFile(p, []byte("everything I wrote"), 0o644)
	body := io.MultiReader(strings.NewReader("every"), errReader{})
	w := httptest.NewRecorder()
	(&handler{}).fsWrite(w, httptest.NewRequest("PUT", "/api/fs/write?path="+url.QueryEscape(p), body))
	if w.Code < 400 {
		t.Fatalf("status %d", w.Code)
	}
	if got := readFile(t, p); got != "everything I wrote" {
		t.Fatalf("the file now holds %q", got)
	}
}

type errReader struct{}

func (errReader) Read([]byte) (int, error) { return 0, errors.New("connection lost") }

func TestReplaceContent(t *testing.T) {
	for _, c := range [][2]string{{"", "new"}, {"short", "much longer"}, {"much longer", "short"}, {"same", "size"}, {"gone", ""}} {
		p := filepath.Join(t.TempDir(), "f")
		os.WriteFile(p, []byte(c[0]), 0o600)
		f, err := os.OpenFile(p, os.O_WRONLY, 0)
		if err != nil {
			t.Fatal(err)
		}
		if err := replaceContent(f, []byte(c[1])); err != nil {
			t.Error(err)
		}
		f.Close()
		if got := readFile(t, p); got != c[1] {
			t.Errorf("%q over %q gives %q", c[1], c[0], got)
		}
	}
}

func TestIsTextAll(t *testing.T) {
	if isText(append([]byte(strings.Repeat("a", 100<<10)), 'c', 0xE9)) {
		t.Error("Latin-1 past the first 64 KiB: saving it would damage it")
	}
}

func batchCall(h func(w *httptest.ResponseRecorder, body io.Reader), paths []string, dest string) *httptest.ResponseRecorder {
	b, _ := json.Marshal(map[string]any{"paths": paths, "dest": dest})
	w := httptest.NewRecorder()
	h(w, strings.NewReader(string(b)))
	return w
}

func TestCopyIntoItselfThroughLink(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "photos")
	os.MkdirAll(filepath.Join(src, "2026"), 0o755)
	os.Symlink(filepath.Join(src, "2026"), filepath.Join(dir, "latest"))
	w := batchCall(func(w *httptest.ResponseRecorder, b io.Reader) {
		(&handler{}).fsCopy(w, httptest.NewRequest("POST", "/api/fs/copy", b))
	}, []string{src}, filepath.Join(dir, "latest"))
	if w.Code != 207 || !strings.Contains(w.Body.String(), `"copy_into_itself"`) {
		t.Fatalf("%d %s", w.Code, w.Body)
	}
	if des, _ := os.ReadDir(filepath.Join(src, "2026")); len(des) != 0 {
		t.Fatalf("copied anyway: %v", des)
	}
}

func TestMoveWholeOrNot(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "a")
	os.MkdirAll(filepath.Join(src, "sub"), 0o750)
	os.WriteFile(filepath.Join(src, "sub", "run"), []byte("x"), 0o751)
	when := time.Now().Add(-time.Hour).Truncate(time.Second)
	os.Chtimes(filepath.Join(src, "sub"), when, when)
	if os.Geteuid() == 0 {
		os.Lchown(filepath.Join(src, "sub", "run"), 1234, 1235)
	}
	if err := copyTree(src, filepath.Join(dir, "b"), true); err != nil {
		t.Fatal(err)
	}
	st, err := os.Stat(filepath.Join(dir, "b", "sub", "run"))
	if err != nil || st.Mode().Perm() != 0o751 {
		t.Fatalf("%v %v", st, err)
	}
	if os.Geteuid() == 0 {
		if uid := ownerOf(st); uid != 1234 {
			t.Errorf("owner %d, want 1234", uid)
		}
	}
	if st, _ := os.Stat(filepath.Join(dir, "b", "sub")); !st.ModTime().Equal(when) {
		t.Errorf("folder's date %v, want %v", st.ModTime(), when)
	}
	if err := mkfifo(filepath.Join(src, "pipe")); err != nil {
		t.Skip(err)
	}
	if copyTree(src, filepath.Join(dir, "c"), true) == nil {
		t.Error("a move would lose the pipe")
	}
	if err := copyTree(src, filepath.Join(dir, "d"), false); err != nil {
		t.Errorf("copy: %v", err)
	}
}

func TestCompressLinks(t *testing.T) {
	dir := t.TempDir()
	os.MkdirAll(filepath.Join(dir, "real", "sub"), 0o755)
	os.WriteFile(filepath.Join(dir, "real", "a.txt"), []byte("a"), 0o644)
	os.Symlink("a.txt", filepath.Join(dir, "real", "b.txt"))
	os.Symlink("real", filepath.Join(dir, "shortcut"))
	z := compress(t, 200, filepath.Join(dir, "shortcut"))
	os.Rename(filepath.Join(dir, "shortcut"), filepath.Join(dir, "aside"))
	got := extract(t, 200, z.Path)
	if s := readFile(t, filepath.Join(got.Path, "a.txt")); s != "a" {
		t.Errorf("a.txt = %q", s)
	}
	if to, err := os.Readlink(filepath.Join(got.Path, "b.txt")); err != nil || to != "a.txt" {
		t.Errorf("b.txt leads to %q (%v)", to, err)
	}
}

func TestLogsSince(t *testing.T) {
	r := httptest.NewRequest("GET", "/?after=2026-12-27T10:00:00.005Z", nil)
	q, _, err := logsQuery(r)
	if err != nil || !strings.HasSuffix(q.Get("since"), ".005000000") {
		t.Fatalf("since=%q (%v): Docker would read .5 s and skip lines", q.Get("since"), err)
	}
	until, _ := time.Parse(time.RFC3339, "2026-12-27T10:00:01Z")
	lines, cursor := parseLogsUntil([]byte("2026-12-27T10:00:00Z a\n2026-12-27T10:00:02Z b\n"), time.Time{}, until)
	if len(lines) != 1 || cursor != "2026-12-27T10:00:00Z" {
		t.Fatalf("%+v %q", lines, cursor)
	}
}
