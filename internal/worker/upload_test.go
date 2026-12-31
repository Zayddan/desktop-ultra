package worker

import (
	"bytes"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/iotest"
)

func TestUploadFolder(t *testing.T) {
	dir := t.TempDir()
	os.Mkdir(filepath.Join(dir, "Photos"), 0o755)
	os.WriteFile(filepath.Join(dir, "a.txt"), nil, 0o644)

	upload := func(fields ...[2]string) *httptest.ResponseRecorder {
		var body bytes.Buffer
		mw := multipart.NewWriter(&body)
		for _, f := range fields {
			if f[0] == "file" {
				fw, _ := mw.CreateFormFile("file", "ignored-name")
				fw.Write([]byte(f[1]))
			} else {
				mw.WriteField(f[0], f[1])
			}
		}
		mw.Close()
		r := httptest.NewRequest("POST", "/api/fs/upload?dir="+url.QueryEscape(dir), &body)
		r.Header.Set("Content-Type", mw.FormDataContentType())
		w := httptest.NewRecorder()
		(&handler{}).fsUpload(w, r)
		return w
	}

	w := upload(
		[2]string{"dir", "Photos"},
		[2]string{"dir", "Photos/2024"},
		[2]string{"dir", "Photos/empty"},
		[2]string{"path", "Photos/2024/beach.jpg"},
		[2]string{"file", "sand"},
		[2]string{"path", "a.txt"},
		[2]string{"file", "loose"},
	)
	if w.Code != 200 {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	var res struct{ Saved []entry }
	json.Unmarshal(w.Body.Bytes(), &res)
	var names []string
	for _, e := range res.Saved {
		names = append(names, e.Name)
	}
	if len(names) != 2 || names[0] != "Photos (2)" || names[1] != "a (2).txt" {
		t.Errorf("saved = %v, want [Photos (2) a (2).txt]", names)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "Photos (2)", "2024", "beach.jpg")); string(b) != "sand" {
		t.Errorf("beach.jpg = %q", b)
	}
	if st, err := os.Stat(filepath.Join(dir, "Photos (2)", "empty")); err != nil || !st.IsDir() {
		t.Errorf("empty folder not created: %v", err)
	}

	for _, bad := range []string{"../x", "Photos/../../x", "/etc", "a//b", "a\\b", "."} {
		if w := upload([2]string{"path", bad}, [2]string{"file", "x"}); w.Code != 400 {
			t.Errorf("path %q: status %d, want 400", bad, w.Code)
		}
	}
	if _, err := os.Stat(filepath.Join(filepath.Dir(dir), "x")); err == nil {
		t.Error("a file escaped the upload folder")
	}
}

func TestUploadInParts(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "big.iso"), nil, 0o644)
	os.WriteFile(filepath.Join(dir, "a.txt"), nil, 0o644)
	h := newHandler(Env{User: "me", Home: dir})
	defer h.uploads.close()
	ask := func(method, path, contentType, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "/api/fs/uploads"+path, strings.NewReader(body))
		r.Header.Set("Content-Type", contentType)
		w := httptest.NewRecorder()
		h.mux.ServeHTTP(w, r)
		return w
	}
	begin := func() string {
		var res struct{ ID string }
		json.Unmarshal(ask("POST", "?dir="+url.QueryEscape(dir), "", "").Body.Bytes(), &res)
		return "/" + res.ID
	}
	want := func(w *httptest.ResponseRecorder, code int) {
		t.Helper()
		if w.Code != code {
			t.Fatalf("status %d, want %d: %s", w.Code, code, w.Body)
		}
	}
	temps := func() int {
		found, _ := filepath.Glob(filepath.Join(dir, uploadTemp+"*"))
		return len(found)
	}

	id := begin()
	chunk := func(offset, length, body string) *httptest.ResponseRecorder {
		return ask("PUT", id+"/chunk?path=big.iso&size=10&offset="+offset+"&length="+length, "", body)
	}
	want(chunk("0", "4", "0123"), 204)
	want(chunk("0", "4", "0123"), 204) // the answer was lost: sent again
	want(chunk("4", "4", "45"), 408)   // cut on the way
	want(chunk("8", "2", "89"), 400)   // a hole
	want(chunk("4", "3", "456"), 204)  // again, smaller
	want(chunk("7", "3", "789"), 204)
	want(chunk("7", "3", "789"), 204) // the last one too

	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	mw.WriteField("dir", "Photos/empty")
	for _, p := range []string{"a.txt", "Photos/b.txt"} {
		mw.WriteField("path", p)
		fw, _ := mw.CreateFormFile("file", "x")
		fw.Write([]byte(p))
	}
	mw.Close()
	for cut := range body.Len() - 1 {
		r := httptest.NewRequest("POST", "/api/fs/uploads"+id+"/files", io.MultiReader(strings.NewReader(body.String()[:cut]), iotest.ErrReader(io.ErrUnexpectedEOF)))
		r.Header.Set("Content-Type", mw.FormDataContentType())
		w := httptest.NewRecorder()
		h.mux.ServeHTTP(w, r)
		if done := cut >= body.Len()-3; w.Code != 408 && !done {
			t.Fatalf("cut at %d of %d: status %d", cut, body.Len(), w.Code)
		}
	}
	want(ask("POST", id+"/files", mw.FormDataContentType(), body.String()), 204)
	want(ask("POST", id+"/files", mw.FormDataContentType(), body.String()), 204)

	for range 2 {
		var res struct{ Saved []entry }
		json.Unmarshal(ask("POST", id+"/finish", "", "").Body.Bytes(), &res)
		var names []string
		for _, e := range res.Saved {
			names = append(names, e.Name)
		}
		if got := strings.Join(names, ","); got != "big (2).iso,Photos,a (2).txt" {
			t.Fatalf("saved = %s", got)
		}
	}
	for name, text := range map[string]string{"big (2).iso": "0123456789", "a (2).txt": "a.txt", "Photos/b.txt": "Photos/b.txt"} {
		if b, _ := os.ReadFile(filepath.Join(dir, name)); string(b) != text {
			t.Errorf("%s = %q", name, b)
		}
	}
	if n := temps(); n != 0 {
		t.Errorf("%d temporary files left", n)
	}

	id = begin()
	want(chunk("0", "4", "0123"), 204)
	if temps() != 1 {
		t.Error("the chunks aren't kept apart until the file is complete")
	}
	want(ask("DELETE", id, "", ""), 204)
	if temps() != 0 {
		t.Error("an upload that stops leaves its file behind")
	}
	want(chunk("4", "4", "4567"), 404)

	id = begin()
	want(ask("PUT", id+"/chunk?path=huge&size=9000000000000000000&offset=0&length=1", "", "x"), 500) // no room: said before sending it all
	for _, bad := range []string{"path=..%2Fx&size=1&offset=0&length=1", "path=x&size=1&offset=0&length=2", "path=x&size=1&offset=-1&length=1", "path=x&size=5&offset=9223372036854775807&length=1"} {
		want(ask("PUT", id+"/chunk?"+bad, "", "x"), 400)
	}
}
