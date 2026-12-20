package worker

import (
	"bytes"
	"encoding/json"
	"mime/multipart"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"testing"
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
