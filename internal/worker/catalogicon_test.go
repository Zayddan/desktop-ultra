package worker

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestImageType(t *testing.T) {
	png := "\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
	for _, c := range []struct{ data, want string }{
		{png, "image/png"},
		{`<svg xmlns="http://www.w3.org/2000/svg"></svg>`, "image/svg+xml"},
		{"\ufeff  <?xml version=\"1.0\"?>\n<svg></svg>", "image/svg+xml"},
		{"<html><script>alert(1)</script></html>", ""},
		{"<?xml version=\"1.0\"?><feed/>", ""},
		{"just text", ""},
	} {
		if got := imageType([]byte(c.data)); got != c.want {
			t.Errorf("imageType(%.20q) = %q, want %q", c.data, got, c.want)
		}
	}
}

func TestAppCatalogIcon(t *testing.T) {
	svg := `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>`
	var srv *httptest.Server
	srv = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/index.json":
			w.Write([]byte(`{"apps":[
				{"id":"com.example.ok","icon":"` + srv.URL + `/icon.svg"},
				{"id":"com.example.page","icon":"` + srv.URL + `/page.html"},
				{"id":"com.example.http","icon":"http://example.com/i.png"},
				{"id":"com.example.none"}]}`))
		case "/icon.svg":
			w.Write([]byte(svg))
		case "/page.html":
			w.Write([]byte("<html><script>alert(1)</script></html>"))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	old := httpClient
	httpClient = srv.Client()
	defer func() { httpClient = old }()
	t.Setenv("DU_APP_CATALOG", srv.URL+"/index.json")

	h := &handler{apps: newAppState()}
	get := func(id string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		h.appCatalogIcon(w, httptest.NewRequest("GET", "/api/apps/catalog/icon?id="+id, nil))
		return w
	}
	w := get("com.example.ok")
	if w.Code != 200 || w.Body.String() != svg || w.Header().Get("Content-Type") != "image/svg+xml" {
		t.Fatalf("icon: %d %q %q", w.Code, w.Header().Get("Content-Type"), w.Body.String())
	}
	if csp := w.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "sandbox") {
		t.Errorf("an SVG icon must be sandboxed, CSP %q", csp)
	}
	for _, id := range []string{"com.example.page", "com.example.http", "com.example.none", "com.example.missing"} {
		if w := get(id); w.Code != 404 {
			t.Errorf("%s: %d, want 404", id, w.Code)
		}
	}
}
