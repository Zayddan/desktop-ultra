package apps

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTranslations(t *testing.T) {
	base := `{"id": "com.example.n", "name": "Notes", "version": "1.0.0", "app": {"entry": "index.html"},
		"widgets": [{"id": "recent", "name": "Recent", "entry": "index.html"}], "translations": %s}`
	for _, c := range []struct{ tr, err string }{
		{`{"fr": {"name": "Notes", "description": "Des notes", "widgets": {"recent": {"name": "Récentes"}}}, "pt-BR": {"name": "Notas"}}`, ""},
		{`{"french": {"name": "Notes"}}`, "not a language code"},
		{`{"fr": {"widgets": {"other": {"name": "X"}}}}`, `no widget "other"`},
		{`{"fr": {"name": "` + strings.Repeat("n", 61) + `"}}`, "name up to 60"},
	} {
		_, err := Load(app(t, strings.Replace(base, "%s", c.tr, 1)))
		if c.err == "" && err != nil || c.err != "" && (err == nil || !strings.Contains(err.Error(), c.err)) {
			t.Errorf("%s: got %v, want %q", c.tr, err, c.err)
		}
	}
}

func TestTranslationsNeedRequires(t *testing.T) {
	dir := app(t, `{"translations": {"fr": {"name": "Notes"}}}`)
	if w := RequiresWarnings(dir, "0.4.0"); len(w) != 1 || !strings.Contains(w[0], `"translations"`) {
		t.Errorf("requires 0.4.0: %v", w)
	}
	if w := RequiresWarnings(dir, "0.5.0"); len(w) != 0 {
		t.Errorf("requires 0.5.0: %v", w)
	}
	write(t, dir, "app.js", `await du.i18n.load(); du.t("title")`)
	if w := RequiresWarnings(dir, "0.4.0"); len(w) != 3 {
		t.Errorf("SDK translation calls: %v", w)
	}
}

func TestAccountNeedsRequires(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(`{"permissions": ["backend", "account"]}`), 0o644)
	if w := RequiresWarnings(dir, "0.5.0"); len(w) != 1 || !strings.Contains(w[0], `"account"`) {
		t.Errorf("requires 0.5.0: %v", w)
	}
	if w := RequiresWarnings(dir, "0.6.0"); len(w) != 0 {
		t.Errorf("requires 0.6.0: %v", w)
	}
}

func TestFullAccount(t *testing.T) {
	for _, c := range []struct {
		requires string
		perms    []string
		backend  bool
		want     bool
	}{
		{"0.6.0", []string{"backend"}, true, false},
		{"0.6.0", []string{"backend", "network"}, true, false},
		{"0.6.0", []string{"backend", "account"}, true, true},
		{"0.5.0", []string{"backend"}, true, true},
		{"", []string{"backend"}, true, true},
		{"0.5.0", nil, false, false},
	} {
		m := &Manifest{Requires: c.requires, Permissions: c.perms}
		if c.backend {
			m.Backend = &Backend{Command: []string{"./x"}}
		}
		if got := m.FullAccount(); got != c.want {
			t.Errorf("requires %q %v: %v, want %v", c.requires, c.perms, got, c.want)
		}
	}
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(`{"permissions": ["backend"], "backend": {"command": ["./x"]}}`), 0o644)
	if w := RequiresWarnings(dir, "0.5.0"); len(w) != 1 || !strings.Contains(w[0], "user's rights") {
		t.Errorf("requires 0.5.0: %v", w)
	}
}
