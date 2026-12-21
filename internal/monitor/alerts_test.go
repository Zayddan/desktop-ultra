package monitor

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

type sink struct {
	mu   sync.Mutex
	got  []Message
	fail bool
}

func (s *sink) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fail {
		http.Error(w, "nope", http.StatusBadGateway)
		return
	}
	var m Message
	json.NewDecoder(r.Body).Decode(&m)
	s.got = append(s.got, m)
}

func TestDeliverOnceAndResolved(t *testing.T) {
	dir := t.TempDir()
	cfg := filepath.Join(dir, "config.json")
	sk := &sink{}
	srv := httptest.NewServer(sk)
	defer srv.Close()
	if err := SaveWebhook(WebhookPath(cfg), Webhook{URL: srv.URL, Format: "json", Resolved: true}); err != nil {
		t.Fatal(err)
	}
	w := NewWatcher(cfg, dir, "")
	w.reloadHook()
	ctx := context.Background()
	set := func(a ...Alert) {
		w.mu.Lock()
		w.current, w.checked = a, true
		w.mu.Unlock()
		w.deliver(ctx)
	}
	disk := Alert{ID: "disk:/", Text: "“/” is 95% full", App: "disks"}
	svc := Alert{ID: "service:x.service", Text: "x failed", App: "services", Critical: true}

	set(disk, svc)
	set(disk, svc)
	if len(sk.got) != 1 || len(sk.got[0].Alerts) != 2 || !sk.got[0].Critical {
		t.Fatalf("first delivery: %+v", sk.got)
	}

	// a restart remembers what was sent
	w2 := NewWatcher(cfg, dir, "")
	w2.reloadHook()
	w2.mu.Lock()
	w2.current, w2.checked = []Alert{disk, svc}, true
	w2.mu.Unlock()
	w2.deliver(ctx)
	if len(sk.got) != 1 {
		t.Fatalf("sent again after a restart: %d", len(sk.got))
	}
	if w2.Status().LastSent == 0 {
		t.Error("the last delivery was forgotten after a restart")
	}

	set(disk)
	if len(sk.got) != 2 || !sk.got[1].Resolved || !strings.Contains(sk.got[1].Text, "x failed") {
		t.Fatalf("resolved: %+v", sk.got[len(sk.got)-1])
	}

	sk.fail = true
	set(disk, svc)
	if w.Status().LastError == "" {
		t.Error("a failed delivery left no error")
	}
	sk.fail = false
	set(disk, svc)
	if len(sk.got) != 3 || w.Status().LastError != "" {
		t.Fatalf("not retried after a failure: %d, %q", len(sk.got), w.Status().LastError)
	}
}

func TestFormats(t *testing.T) {
	var body, ctype, title string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		body, ctype, title = string(b), r.Header.Get("Content-Type"), r.Header.Get("Title")
	}))
	defer srv.Close()
	m := TestMessage("box", "https://box.example")
	for format, want := range map[string]string{"slack": `"text":"*Desktop Ultra on box*`, "discord": `"content":"**Desktop Ultra on box**`, "json": `"host":"box"`} {
		if err := Send(context.Background(), Webhook{URL: srv.URL, Format: format}, m); err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(body, want) || ctype != "application/json" {
			t.Errorf("%s: %s %s", format, ctype, body)
		}
	}
	if err := Send(context.Background(), Webhook{URL: srv.URL, Format: "ntfy"}, m); err != nil {
		t.Fatal(err)
	}
	if title != "Desktop Ultra on box" || !strings.HasPrefix(body, "This is a test") {
		t.Errorf("ntfy: %q %q", title, body)
	}
	if (Webhook{URL: "ftp://x", Format: "json"}).Validate() == nil || (Webhook{URL: "https://x", Format: "fax"}).Validate() == nil {
		t.Error("a bad webhook passed")
	}
}
