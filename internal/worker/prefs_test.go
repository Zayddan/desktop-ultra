package worker

import (
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPrefsUnreadableKept(t *testing.T) {
	home := t.TempDir()
	h := &handler{}
	h.env.Home = home
	dir := filepath.Join(home, ".config", "desktop-ultra")
	os.MkdirAll(dir, 0o700)
	p := filepath.Join(dir, "ui.json")

	get := func() string {
		r := httptest.NewRequest("GET", "/api/prefs/ui", nil)
		r.SetPathValue("name", "ui")
		w := httptest.NewRecorder()
		h.prefGet(w, r)
		return w.Body.String()
	}
	put := func(body string) {
		t.Helper()
		r := httptest.NewRequest("PUT", "/api/prefs/ui", strings.NewReader(body))
		r.SetPathValue("name", "ui")
		w := httptest.NewRecorder()
		h.prefPut(w, r)
		if w.Code != 200 {
			t.Fatalf("status %d: %s", w.Code, w.Body)
		}
	}

	damaged := `{"theme": "dark", "accent": "blue"`
	os.WriteFile(p, []byte(damaged), 0o600)
	if got := get(); got != "{}" {
		t.Errorf("read %q", got)
	}
	put(`{"theme":"light"}`)
	put(`{"theme":"auto"}`)
	if got := readFile(t, p+".unreadable"); got != damaged {
		t.Errorf("kept %q", got)
	}
	if got := get(); got != `{"theme":"auto"}` {
		t.Errorf("read back %q", got)
	}
}
