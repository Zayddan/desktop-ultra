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
	"time"

	"desktop-ultra/internal/docker"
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
	if err := SaveFile(FilePath(cfg), File{Webhook: Webhook{URL: srv.URL, Format: "json", Resolved: true}, Rules: DefaultRules()}); err != nil {
		t.Fatal(err)
	}
	w := NewWatcher(cfg, dir, "", nil, nil, nil)
	w.reload()
	ctx := context.Background()
	set := func(a ...Alert) {
		w.mu.Lock()
		w.current, w.checkedAt = a, time.Now()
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
	w2 := NewWatcher(cfg, dir, "", nil, nil, nil)
	w2.reload()
	w2.mu.Lock()
	w2.current, w2.checkedAt = []Alert{disk, svc}, time.Now()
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
	m := TestMessage("box", "https://box.example", "")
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

func TestRuleOffIsNotResolved(t *testing.T) {
	dir := t.TempDir()
	cfg := filepath.Join(dir, "config.json")
	sk := &sink{}
	srv := httptest.NewServer(sk)
	defer srv.Close()
	f := File{Webhook: Webhook{URL: srv.URL, Format: "json", Resolved: true}, Rules: DefaultRules()}
	SaveFile(FilePath(cfg), f)
	w := NewWatcher(cfg, dir, "", nil, nil, nil)
	w.reload()
	w.current, w.checkedAt = []Alert{{ID: "service:x.service", Text: "x failed"}}, time.Now()
	w.deliver(context.Background())
	f.Rules.Services.On = false
	w.rules = f.Rules
	w.current = nil
	w.deliver(context.Background())
	if len(sk.got) != 1 {
		t.Fatalf("turning a kind of alert off sent %d messages", len(sk.got))
	}
}

func TestRestartIsNotResolved(t *testing.T) {
	dir := t.TempDir()
	cfg := filepath.Join(dir, "config.json")
	sk := &sink{}
	srv := httptest.NewServer(sk)
	defer srv.Close()
	SaveFile(FilePath(cfg), File{Webhook: Webhook{URL: srv.URL, Format: "json", Resolved: true}, Rules: DefaultRules()})
	pools := NewPoolWatcher()
	w := NewWatcher(cfg, dir, "", nil, nil, pools)
	w.reload()
	w.current, w.checkedAt = []Alert{{ID: "pool:degraded:raid:md0", Text: "md0"}, {ID: "temp:cpu", Text: "hot"}}, time.Now()
	w.deliver(context.Background())

	w = NewWatcher(cfg, dir, "", nil, nil, pools)
	w.reload()
	w.checkedAt = time.Now()
	w.heat["temp:cpu"] = time.Now()
	w.deliver(context.Background())
	if len(sk.got) != 1 {
		t.Fatalf("resolved too early: %+v", sk.got)
	}

	pools.at = time.Now()
	delete(w.heat, "temp:cpu")
	w.deliver(context.Background())
	if len(sk.got) != 2 || !sk.got[1].Resolved {
		t.Fatalf("not resolved: %+v", sk.got)
	}
}

func TestNoAnswerIsNotResolved(t *testing.T) {
	dir := t.TempDir()
	cfg := filepath.Join(dir, "config.json")
	sk := &sink{}
	srv := httptest.NewServer(sk)
	defer srv.Close()
	SaveFile(FilePath(cfg), File{Webhook: Webhook{URL: srv.URL, Format: "json", Resolved: true}, Rules: DefaultRules()})
	w := NewWatcher(cfg, dir, "", nil, nil, nil)
	w.reload()
	w.current, w.checkedAt = []Alert{{ID: "container:web", Text: "web"}, {ID: "disk:/mnt/nas", Text: "nas"}}, time.Now()
	w.deliver(context.Background())
	w.current, w.missed = nil, []string{"container:", "disk:/mnt/nas"}
	w.deliver(context.Background())
	if len(sk.got) != 1 {
		t.Fatalf("resolved without an answer: %+v", sk.got)
	}
	w.missed = []string{"disk:/mnt/nas"}
	w.deliver(context.Background())
	if len(sk.got) != 2 || !sk.got[1].Resolved || !strings.Contains(sk.got[1].Text, "web") {
		t.Fatalf("not resolved: %+v", sk.got)
	}
}

func TestRedirectIsNotSent(t *testing.T) {
	sk := &sink{}
	to := httptest.NewServer(sk)
	defer to.Close()
	code := http.StatusMovedPermanently
	from := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, to.URL, code) }))
	defer from.Close()
	hook := Webhook{URL: from.URL, Format: "json"}
	if err := Send(context.Background(), hook, Message{Title: "x"}); err == nil || !strings.Contains(err.Error(), "new address") {
		t.Fatalf("a redirect that drops the message counted as sent: %v", err)
	}
	code = http.StatusPermanentRedirect // keeps the POST
	if err := Send(context.Background(), hook, Message{Title: "x"}); err != nil || len(sk.got) != 1 || sk.got[0].Title != "x" {
		t.Fatalf("308: %v, %+v", err, sk.got)
	}
}

func TestContainerAlerts(t *testing.T) {
	exit := func(code int, oom bool) *docker.Exit {
		var e docker.Exit
		e.State.ExitCode, e.State.OOMKilled = code, oom
		return &e
	}
	list := []containerInfo{
		{Names: []string{"/web"}, State: "exited", Status: "Exited (1) 2 minutes ago", exit: exit(1, false)},
		{Names: []string{"/db"}, State: "exited", Status: "Exited (0) 1 hour ago"},
		{Names: []string{"/cache"}, State: "exited", Status: "Exited (143) 1 hour ago"},
		{Names: []string{"/api"}, State: "restarting", Status: "Restarting (1) 3 seconds ago"},
		{Names: []string{"/app"}, State: "running", Status: "Up 2 hours (unhealthy)"},
		{Names: []string{"/ok"}, State: "running", Status: "Up 2 hours (healthy)"},
		{Names: []string{"/big"}, State: "exited", Status: "Exited (137) 5 minutes ago", exit: exit(137, true)},
		{Names: []string{"/slow"}, State: "exited", Status: "Exited (137) 5 minutes ago", exit: exit(137, false)},
	}
	var got []string
	for _, a := range containerAlerts(list) {
		got = append(got, a.ID)
	}
	want := "container:web container:api container:app container:big"
	if strings.Join(got, " ") != want {
		t.Errorf("got %v, want %s", got, want)
	}
}

func TestRulesValidate(t *testing.T) {
	r := DefaultRules()
	if err := r.Validate(); err != nil {
		t.Fatal(err)
	}
	r.CPU.Threshold = 10
	if r.Validate() == nil {
		t.Error("a 10% CPU threshold passed")
	}
	r = DefaultRules()
	r.Memory.Minutes = 0
	if r.Validate() == nil {
		t.Error("0 minutes passed")
	}
}

func TestSustained(t *testing.T) {
	h := &History{}
	now := time.Unix(1_800_000_000, 0)
	add := func(v float32, mins int) {
		h.samples = nil
		for i := mins; i >= 1; i-- {
			var s sample
			s.t = now.Add(-time.Duration(i) * time.Minute).Unix()
			s.v[0] = v
			h.samples = append(h.samples, s)
		}
	}
	w := &Watcher{history: h}
	r := Rule{On: true, Threshold: 90, Minutes: 10}
	cpu := func(on bool) bool {
		_, ok, _ := w.sustained("cpu", "cpu", "cpu_high", "CPU at %d%% for %d minutes", r, 100, on, now)
		return ok
	}
	add(95, 3)
	if cpu(false) {
		t.Error("3 minutes of samples fired a 10-minute rule")
	}
	if _, _, known := w.sustained("cpu", "cpu", "cpu_high", "CPU at %d%% for %d minutes", r, 100, true, now); known {
		t.Error("3 minutes of samples settled a 10-minute rule")
	}
	add(95, 15)
	if !cpu(false) {
		t.Error("95% for 15 minutes didn't fire")
	}
	add(87, 15)
	if cpu(false) || !cpu(true) {
		t.Error("87%: should not start an alert, but should keep one going")
	}
	add(80, 15)
	if cpu(true) {
		t.Error("80% kept the alert")
	}
}

func TestAnswerText(t *testing.T) {
	for in, want := range map[string]string{
		`{"message": "Unknown Webhook", "code": 10015}`:     ": Unknown Webhook",
		`{"code":40035,"http":400,"error":"invalid topic"}`: ": invalid topic",
		"invalid_payload":               ": invalid_payload",
		"<html><body>502</body></html>": "",
		"":                              "",
	} {
		if got := answerText([]byte(in)); got != want {
			t.Errorf("%q: %q, want %q", in, got, want)
		}
	}
}

func TestTemplate(t *testing.T) {
	m := Message{Host: "box", Title: "box: \"web\" failed", Text: "line 1\nline 2", Critical: true, Time: 1_800_000_000, Alerts: []Alert{{ID: "x", Text: "x"}}}
	b, err := render(`{"msg": "{{ title }}", "body": "{{text}}", "sev": "{{severity}}", "n": {{timestamp}}, "list": {{alerts}}, "at": "{{time}}"}`, m)
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	if got["msg"] != `box: "web" failed` || got["body"] != "line 1\nline 2" || got["sev"] != "critical" || got["n"] != 1.8e9 || got["at"] != "2027-01-15T08:00:00Z" {
		t.Errorf("rendered %s", b)
	}
	if _, err := render(`{"a": "{{nope}}"}`, m); err == nil || !strings.Contains(err.Error(), "{{nope}}") {
		t.Errorf("unknown placeholder: %v", err)
	}
	if _, err := render("{\n\"a\": {{title}}\n}", m); err == nil || !strings.Contains(err.Error(), "between quotes") {
		t.Errorf("text outside quotes: %v", err)
	}
	if _, err := render(`{"a": "x \" {{title}}"}`, m); err != nil {
		t.Errorf("an escaped quote ended the string: %v", err)
	}
	if _, err := render("{\n\"a\": 1,\n\"b\" {{timestamp}}\n}", m); err == nil || !strings.Contains(err.Error(), "line 3") {
		t.Errorf("invalid JSON: %v", err)
	}
}

func TestCustomSend(t *testing.T) {
	var body, auth, ctype string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		body, auth, ctype = string(b), r.Header.Get("Authorization"), r.Header.Get("Content-Type")
	}))
	defer srv.Close()
	w := Webhook{URL: srv.URL, Format: "json", Template: `{"message": "{{text}}", "priority": 5}`, Headers: "Authorization: Bearer abc\n"}
	if err := w.Validate(); err != nil {
		t.Fatal(err)
	}
	if err := Send(context.Background(), w, TestMessage("box", "", "")); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(body, `{"message": "This is a test`) || auth != "Bearer abc" || ctype != "application/json" {
		t.Errorf("%s %q %q", body, auth, ctype)
	}
	for _, h := range []string{"Host: x", "no colon", "Bad Name: x"} {
		if (Webhook{URL: srv.URL, Format: "json", Headers: h}).Validate() == nil {
			t.Errorf("header %q passed", h)
		}
	}
}

func TestLanguage(t *testing.T) {
	w := &Watcher{host: "box"}
	a := Alert{Text: "2 updates to install", Code: "updates_all", Args: map[string]any{"count": 2}}
	a.Text = localized("fr", a)
	m := w.message([]Alert{a}, "fr")
	if m.Title != "box : 2 mises à jour à installer" || m.Text != "2 mises à jour à installer sur box." {
		t.Errorf("fr: %q %q", m.Title, m.Text)
	}
	if m := w.message([]Alert{{Text: "Disk full", Code: "unknown_code"}}, "fr"); m.Text != "Disk full sur box." {
		t.Errorf("an alert without French keeps its English: %q", m.Text)
	}
	if m := w.resolved([]string{"x", "y"}, "en"); m.Title != "box: 2 problems resolved" {
		t.Errorf("en: %q", m.Title)
	}
	if (Webhook{URL: "https://x", Format: "json", Lang: "xx"}).Validate() == nil {
		t.Error("an unknown language passed")
	}
}
