package monitor

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"desktop-ultra/internal/sysmgr"
)

// Alert is something to look at, the same for as long as the problem lasts.
type Alert struct {
	ID       string         `json:"id"`
	Text     string         `json:"text"`
	App      string         `json:"app"`
	Props    map[string]any `json:"props,omitempty"`
	Critical bool           `json:"critical,omitempty"`
}

const (
	full     = 0.9
	critical = 0.97
	every    = 2 * time.Minute
)

// memory and pseudo file systems: full means nothing there
var skipFS = map[string]bool{"tmpfs": true, "devtmpfs": true, "squashfs": true, "overlay": true, "ramfs": true, "efivarfs": true, "iso9660": true}

// WebhookStatus is what Settings shows of the webhook.
type WebhookStatus struct {
	Set       bool   `json:"set"`
	Host      string `json:"host,omitempty"`
	Format    string `json:"format,omitempty"`
	Resolved  bool   `json:"resolved,omitempty"`
	LastSent  int64  `json:"lastSent,omitempty"` // ms
	LastError string `json:"lastError,omitempty"`
}

type Watcher struct {
	hookPath  string
	statePath string
	link      string
	host      string

	mu      sync.Mutex
	current []Alert
	checked bool
	hook    Webhook
	hookMod time.Time
	status  WebhookStatus

	updates    []Alert
	updatesKey string
	updatesAt  time.Time

	// what the webhook was told, so a restart doesn't tell it again
	sent sentState
}

type sentState struct {
	To  string            `json:"to"` // a hash of the webhook address
	IDs map[string]string `json:"ids"`
	// the last delivery (ms)
	Last int64 `json:"last,omitempty"`
}

// NewWatcher reads the webhook from beside configPath; link is the address
// put in messages ("" for none).
func NewWatcher(configPath, dataDir, link string) *Watcher {
	host, _ := os.Hostname()
	w := &Watcher{hookPath: WebhookPath(configPath), statePath: filepath.Join(dataDir, "alerts-sent.json"), link: link, host: host}
	if b, err := os.ReadFile(w.statePath); err == nil {
		json.Unmarshal(b, &w.sent)
	}
	return w
}

// Current is the alerts found by the last check, nil before the first.
func (w *Watcher) Current() ([]Alert, bool) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.current, w.checked
}

func (w *Watcher) Status() WebhookStatus {
	w.mu.Lock()
	defer w.mu.Unlock()
	st := w.status
	if st.Set && w.sent.To == hookID(w.hook.URL) {
		st.LastSent = w.sent.Last
	}
	return st
}

func (w *Watcher) Run(ctx context.Context) {
	w.reloadHook()
	w.check(ctx)
	tick := time.NewTicker(every)
	defer tick.Stop()
	// a webhook saved in Settings is picked up within seconds
	poll := time.NewTicker(10 * time.Second)
	defer poll.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			w.reloadHook()
			w.check(ctx)
		case <-poll.C:
			if w.reloadHook() {
				w.deliver(ctx)
			}
		}
	}
}

func (w *Watcher) reloadHook() bool {
	st, err := os.Stat(w.hookPath)
	var mod time.Time
	if err == nil {
		mod = st.ModTime()
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if mod.Equal(w.hookMod) {
		return false
	}
	w.hookMod = mod
	hook, lerr := LoadWebhook(w.hookPath)
	if lerr != nil {
		log.Printf("alerts: %v", lerr)
		hook = Webhook{}
	}
	changed := hook != w.hook
	w.hook = hook
	w.status = WebhookStatus{Set: hook.URL != "", Host: hook.Host(), Format: hook.Format, Resolved: hook.Resolved}
	return changed
}

func (w *Watcher) check(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	var next []Alert
	if fss, err := sysmgr.Filesystems(); err == nil {
		next = append(next, diskAlerts(fss)...)
	}
	if svcs, err := sysmgr.ListServices(ctx); err == nil {
		for _, s := range svcs {
			if s.Active == "failed" {
				next = append(next, Alert{ID: "service:" + s.Name, Text: strings.TrimSuffix(s.Name, ".service") + " failed", App: "services", Props: map[string]any{"unit": s.Name}, Critical: true})
			}
		}
	}
	next = append(next, w.updateAlerts(ctx)...)
	w.mu.Lock()
	w.current, w.checked = next, true
	w.mu.Unlock()
	w.deliver(ctx)
}

func diskAlerts(fss []sysmgr.Filesystem) []Alert {
	var out []Alert
	for _, f := range fss {
		if f.ReadOnly || f.Size == 0 || skipFS[f.Type] {
			continue
		}
		used := float64(f.Used) / float64(f.Size)
		if used < full {
			continue
		}
		out = append(out, Alert{
			ID:       "disk:" + f.Mount,
			Text:     fmt.Sprintf("“%s” is %d%% full", f.Mount, int(used*100)),
			App:      "disks",
			Props:    map[string]any{"usage": f.Mount},
			Critical: used >= critical,
		})
	}
	return out
}

// updateAlerts reads the package lists again only once they changed (a
// refresh, an install) or every few hours: it takes a second or two.
func (w *Watcher) updateAlerts(ctx context.Context) []Alert {
	key := ""
	for _, p := range []string{"/var/lib/dpkg/status", "/var/lib/apt/lists", "/var/lib/rpm", "/var/cache/dnf", "/run/reboot-required"} {
		if st, err := os.Stat(p); err == nil {
			key += p + st.ModTime().String()
		}
	}
	if key == w.updatesKey && time.Since(w.updatesAt) < 6*time.Hour {
		return w.updates
	}
	info, err := sysmgr.ListUpdates(ctx)
	if err != nil {
		return w.updates
	}
	var out []Alert
	security := 0
	for _, u := range info.Updates {
		if u.Security {
			security++
		}
	}
	if security > 0 {
		s := ""
		if security > 1 {
			s = "s"
		}
		out = append(out, Alert{ID: "updates:security", Text: fmt.Sprintf("%d security update%s to install", security, s), App: "updates"})
	}
	if info.RebootRequired {
		out = append(out, Alert{ID: "updates:reboot", Text: "Restart the server to finish updating", App: "updates"})
	}
	w.updates, w.updatesKey, w.updatesAt = out, key, time.Now()
	return out
}

func hookID(u string) string {
	h := sha256.Sum256([]byte(u))
	return hex.EncodeToString(h[:8])
}

// deliver tells the webhook what changed since it was last told. When a
// delivery fails nothing is marked as sent, so the next check tries again.
func (w *Watcher) deliver(ctx context.Context) {
	w.mu.Lock()
	hook, current, checked := w.hook, w.current, w.checked
	w.mu.Unlock()
	if hook.URL == "" || !checked {
		return
	}
	to := hookID(hook.URL)
	sent := w.sent
	if sent.To != to || sent.IDs == nil {
		sent = sentState{To: to, IDs: map[string]string{}}
	}
	now := map[string]bool{}
	var fresh []Alert
	for _, a := range current {
		now[a.ID] = true
		if _, ok := sent.IDs[a.ID]; !ok {
			fresh = append(fresh, a)
		}
	}
	var gone []string
	for id, text := range sent.IDs {
		if !now[id] {
			gone = append(gone, text)
		}
	}

	ids := map[string]string{}
	for id, text := range sent.IDs {
		ids[id] = text
	}
	var err error
	delivered := false
	if len(fresh) > 0 {
		if err = Send(ctx, hook, w.message(fresh)); err == nil {
			delivered = true
			for _, a := range fresh {
				ids[a.ID] = a.Text
			}
		}
	}
	if err == nil && len(gone) > 0 {
		if hook.Resolved {
			err = Send(ctx, hook, w.resolved(gone))
			delivered = delivered || err == nil
		}
		if err == nil {
			for id := range ids {
				if !now[id] {
					delete(ids, id)
				}
			}
		}
	}

	w.mu.Lock()
	defer w.mu.Unlock()
	last := sent.Last
	if delivered {
		last, w.status.LastError = time.Now().UnixMilli(), ""
	}
	if err != nil {
		w.status.LastError = err.Error()
		log.Printf("alerts: %v", err)
	}
	if len(fresh) == 0 && len(gone) == 0 && sent.To == w.sent.To {
		return
	}
	w.sent = sentState{To: to, IDs: ids, Last: last}
	if b, err := json.Marshal(w.sent); err == nil {
		if err := os.WriteFile(w.statePath, b, 0o600); err != nil {
			log.Printf("alerts: %v", err)
		}
	}
}

func (w *Watcher) message(fresh []Alert) Message {
	m := Message{Host: w.host, Alerts: fresh, Link: w.link}
	for _, a := range fresh {
		m.Critical = m.Critical || a.Critical
	}
	if len(fresh) == 1 {
		m.Title = w.host + ": " + fresh[0].Text
		m.Text = fresh[0].Text + " on " + w.host + "."
		return m
	}
	m.Title = fmt.Sprintf("%s: %d things need your attention", w.host, len(fresh))
	lines := make([]string, len(fresh))
	for i, a := range fresh {
		lines[i] = "- " + a.Text
	}
	m.Text = strings.Join(lines, "\n")
	return m
}

func (w *Watcher) resolved(texts []string) Message {
	m := Message{Host: w.host, Resolved: true, Link: w.link, Alerts: []Alert{}}
	if len(texts) == 1 {
		m.Title = w.host + ": resolved"
		m.Text = "No longer a problem: " + texts[0] + "."
		return m
	}
	m.Title = fmt.Sprintf("%s: %d problems resolved", w.host, len(texts))
	lines := make([]string, len(texts))
	for i, t := range texts {
		lines[i] = "- " + t
	}
	m.Text = "No longer a problem:\n" + strings.Join(lines, "\n")
	return m
}
