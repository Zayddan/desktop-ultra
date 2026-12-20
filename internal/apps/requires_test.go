package apps

import (
	"strings"
	"testing"
)

func TestRequires(t *testing.T) {
	defer func(v string) { Version = v }(Version)
	Version = "0.2.0"
	newer := app(t, `{"id": "com.example.n", "name": "N", "version": "1.0.0", "requires": "0.3.0",
		"app": {"entry": "index.html"}, "someFutureField": true}`)
	if _, err := Load(newer); err == nil || !strings.Contains(err.Error(), "needs Desktop Ultra 0.3.0 or later; this server runs 0.2.0") {
		t.Errorf("newer app: %v", err)
	}
	ok := app(t, `{"id": "com.example.n", "name": "N", "version": "1.0.0", "requires": "0.2.0", "app": {"entry": "index.html"}}`)
	if _, err := Load(ok); err != nil {
		t.Errorf("app for this version: %v", err)
	}
	bad := app(t, `{"id": "com.example.n", "name": "N", "version": "1.0.0", "requires": "soon", "app": {"entry": "index.html"}}`)
	if _, err := Load(bad); err == nil || !strings.Contains(err.Error(), "requires") {
		t.Errorf("bad requires: %v", err)
	}
	Version = "0.1.0-dev"
	if TooOld("9.0.0") {
		t.Error("a development build refused an app")
	}
}

func TestRequiresWarnings(t *testing.T) {
	dir := app(t, `{}`)
	write(t, dir, "index.html", `<script>DesktopUltra.menus.set([])</script>`)
	if w := RequiresWarnings(dir, ""); len(w) != 1 || !strings.Contains(w[0], "menus.set needs Desktop Ultra 0.2.0") {
		t.Errorf("no requires: %v", w)
	}
	if w := RequiresWarnings(dir, "0.2.0"); len(w) != 1 || !strings.Contains(w[0], "don't know \"requires\"") {
		t.Errorf("requires 0.2.0: %v", w)
	}
	if w := RequiresWarnings(dir, "0.3.0"); len(w) != 0 {
		t.Errorf("requires 0.3.0: %v", w)
	}
}
