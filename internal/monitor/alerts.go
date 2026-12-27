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
	"slices"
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
	// Code and Args let the interface show Text in its own language
	Code string         `json:"code,omitempty"`
	Args map[string]any `json:"args,omitempty"`
}

const every = 2 * time.Minute

// memory and pseudo file systems: full means nothing there
var skipFS = map[string]bool{"tmpfs": true, "devtmpfs": true, "squashfs": true, "overlay": true, "ramfs": true, "efivarfs": true, "iso9660": true}

// WebhookStatus is what Settings shows of the webhook.
type WebhookStatus struct {
	Set       bool   `json:"set"`
	Host      string `json:"host,omitempty"`
	Format    string `json:"format,omitempty"`
	Resolved  bool   `json:"resolved,omitempty"`
	Custom    bool   `json:"custom,omitempty"`   // a message of its own
	LastSent  int64  `json:"lastSent,omitempty"` // ms
	LastError string `json:"lastError,omitempty"`
}

type Watcher struct {
	kick      chan struct{}
	path      string
	statePath string
	link      string
	host      string
	history   *History
	drives    *DriveWatcher
	pools     *PoolWatcher

	mu        sync.Mutex
	current   []Alert
	checkedAt time.Time
	hook      Webhook
	rules     Rules
	fileMod   time.Time
	status    WebhookStatus

	updates    []Alert
	updatesKey string
	updatesAt  time.Time
	images     map[string]imageCheck
	heat       heatWatch
	// what the last check couldn't look at: an alert ID, or a kind ("disk:")
	missed []string

	// what the webhook was told, so a restart doesn't tell it again
	sent sentState
}

type sentState struct {
	To  string            `json:"to"` // a hash of the webhook address
	IDs map[string]string `json:"ids"`
	// the last delivery (ms)
	Last int64 `json:"last,omitempty"`
}

// NewWatcher reads its settings from beside configPath; link is the address
// put in messages ("" for none); CPU and memory alerts come from history.
func NewWatcher(configPath, dataDir, link string, history *History, drives *DriveWatcher, pools *PoolWatcher) *Watcher {
	host, _ := os.Hostname()
	w := &Watcher{kick: make(chan struct{}, 1), path: FilePath(configPath), statePath: filepath.Join(dataDir, "alerts-sent.json"), link: link, host: host, history: history, drives: drives, pools: pools, heat: heatWatch{}, rules: DefaultRules()}
	if b, err := os.ReadFile(w.statePath); err == nil {
		json.Unmarshal(b, &w.sent)
	}
	return w
}

// Current is the alerts found by the last check, and when it ran (zero
// before the first).
func (w *Watcher) Current() ([]Alert, time.Time) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.current, w.checkedAt
}

func (w *Watcher) Rules() Rules {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.rules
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

// Refresh reads the settings file if it changed, so a page asking right
// after a save sees it, and checks again with them soon.
func (w *Watcher) Refresh() {
	if w.reload() {
		select {
		case w.kick <- struct{}{}:
		default:
		}
	}
}

func (w *Watcher) Run(ctx context.Context) {
	w.reload()
	w.check(ctx)
	tick := time.NewTicker(every)
	defer tick.Stop()
	// a change saved in Settings is picked up within seconds
	poll := time.NewTicker(5 * time.Second)
	defer poll.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			w.reload()
			w.check(ctx)
		case <-poll.C:
			if w.reload() {
				w.check(ctx)
			}
		case <-w.kick:
			w.check(ctx)
		}
	}
}

func (w *Watcher) reload() bool {
	st, err := os.Stat(w.path)
	var mod time.Time
	if err == nil {
		mod = st.ModTime()
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if mod.Equal(w.fileMod) {
		return false
	}
	w.fileMod = mod
	f, lerr := LoadFile(w.path)
	if lerr != nil {
		// a slip in the file doesn't stop the alerts already set up
		log.Printf("alerts: %v", lerr)
		return false
	}
	changed := f.Webhook != w.hook || f.Rules != w.rules
	w.hook, w.rules = f.Webhook, f.Rules
	w.status = WebhookStatus{Set: f.Webhook.URL != "", Host: f.Webhook.Host(), Format: f.Webhook.Format, Resolved: f.Webhook.Resolved, Custom: f.Webhook.Template != ""}
	return changed
}

func (w *Watcher) check(parent context.Context) {
	ctx, cancel := context.WithTimeout(parent, 2*time.Minute)
	defer cancel()
	w.mu.Lock()
	rules, before := w.rules, w.current
	firing := map[string]bool{}
	for _, a := range before {
		firing[a.ID] = true
	}
	w.mu.Unlock()

	var next []Alert
	now := time.Now()
	// no answer isn't good news: what was wrong still is
	w.missed = nil
	miss := func(what string) {
		w.missed = append(w.missed, what)
		for _, a := range before {
			found := slices.ContainsFunc(next, func(n Alert) bool { return n.ID == a.ID })
			if !found && covers(what, a.ID) && rules.rule(a.ID).On {
				next = append(next, a)
			}
		}
	}
	if rules.CPU.On {
		if a, ok, known := w.sustained("cpu", "cpu", "cpu_high", "CPU at %d%% for %d minutes", rules.CPU, 100, firing["cpu"], now); ok {
			next = append(next, a)
		} else if !known {
			miss("cpu")
		}
	}
	if rules.Memory.On {
		if a, ok, known := w.sustained("mem", "memory", "memory_high", "Memory %d%% used for %d minutes", rules.Memory, float64(sysmgr.ReadCounters().MemTotal), firing["memory"], now); ok {
			next = append(next, a)
		} else if !known {
			miss("memory")
		}
	}
	if rules.Temp.On {
		next = append(next, w.heat.alerts(sysmgr.ReadTemps(ctx), rules.Temp, now)...)
	} else {
		clear(w.heat)
	}
	if rules.Disk.On {
		if fss, err := sysmgr.Filesystems(); err == nil {
			next = append(next, diskAlerts(fss, rules.Disk.Threshold)...)
			for _, f := range fss {
				if f.Offline {
					miss("disk:" + f.Mount)
				}
			}
		} else {
			miss("disk:")
		}
	}
	if rules.Drives.On && w.drives != nil {
		list, _ := w.drives.Current()
		next = append(next, driveAlerts(list)...)
	}
	if rules.Pools.On && w.pools != nil {
		next = append(next, poolAlerts(w.pools.Current())...)
	}
	if rules.Services.On || rules.Tasks.On {
		if svcs, err := sysmgr.ListServices(ctx); err == nil {
			for _, a := range serviceAlerts(svcs) {
				if rules.rule(a.ID).On {
					next = append(next, a)
				}
			}
		} else {
			miss("service:")
			miss("task:")
		}
	}
	if rules.Containers.On || rules.Images.On {
		if list, ok := listContainers(ctx); ok {
			if rules.Containers.On {
				next = append(next, containerAlerts(list)...)
				for _, c := range list {
					if c.unread {
						miss("container:" + c.name())
					}
				}
			}
			if rules.Images.On {
				next = append(next, w.imageAlerts(ctx, list, miss)...)
			}
		} else {
			miss("container:")
			miss("image:")
		}
	}
	updates, known := w.updateAlerts(ctx)
	if !known {
		miss("updates:")
	}
	for _, a := range updates {
		if rules.rule(a.ID).On {
			next = append(next, a)
		}
	}
	w.mu.Lock()
	w.current, w.checkedAt = next, time.Now()
	w.mu.Unlock()
	// its own time: a slow check must not leave none to tell about it
	send, stop := context.WithTimeout(parent, time.Minute)
	defer stop()
	w.deliver(send)
}

// covers: what is the alert ID itself, or its kind ("disk:").
func covers(what, id string) bool {
	return what == id || strings.HasSuffix(what, ":") && strings.HasPrefix(id, what)
}

// sustained: the average over the rule's minutes is above its threshold. Once
// on, an alert stays until the average is 5 points below, so that a value
// hovering around the threshold doesn't send it again and again. known is false
// when too little was measured to tell.
func (w *Watcher) sustained(metric, id, code, text string, r Rule, total float64, on bool, now time.Time) (a Alert, ok, known bool) {
	if w.history == nil || total <= 0 {
		return Alert{}, false, false
	}
	avg, n := w.history.Average(metric, time.Duration(r.Minutes)*time.Minute, now)
	// most of the window must be there: just after a start it isn't
	if n < max(1, r.Minutes*4/5) {
		return Alert{}, false, false
	}
	pct := avg / total * 100
	limit := float64(r.Threshold)
	if on {
		limit -= 5
	}
	if pct < limit {
		return Alert{}, false, true
	}
	return Alert{
		ID:       id,
		Text:     fmt.Sprintf(text, int(pct), r.Minutes),
		App:      "activity",
		Critical: pct >= 98,
		Code:     code,
		Args:     map[string]any{"pct": int(pct), "minutes": r.Minutes},
	}, true, true
}

// serviceAlerts: the failed services; one that belongs to a scheduled task is
// the task's failure, not a service's.
func serviceAlerts(svcs []sysmgr.Service) []Alert {
	var out []Alert
	for _, s := range svcs {
		if s.Active != "failed" {
			continue
		}
		name := strings.TrimSuffix(s.Name, ".service")
		a := Alert{ID: "service:" + s.Name, Text: "Service “" + name + "” failed", App: "services", Props: map[string]any{"unit": s.Name}, Critical: true, Code: "service_failed", Args: map[string]any{"name": name}}
		if strings.HasPrefix(name, sysmgr.TaskPrefix) {
			a = Alert{ID: "task:" + name, Text: "Task “" + s.Description + "” failed", App: "tasks", Props: map[string]any{"task": name + ".timer"}, Critical: true, Code: "task_failed", Args: map[string]any{"name": s.Description}}
		}
		out = append(out, a)
	}
	return out
}

func diskAlerts(fss []sysmgr.Filesystem, threshold int) []Alert {
	var out []Alert
	for _, f := range fss {
		if f.ReadOnly || f.Size == 0 || skipFS[f.Type] {
			continue
		}
		used := float64(f.Used) / float64(f.Size)
		if used*100 < float64(threshold) {
			continue
		}
		out = append(out, Alert{
			ID:       "disk:" + f.Mount,
			Text:     fmt.Sprintf("“%s” is %d%% full", f.Mount, int(used*100)),
			App:      "disks",
			Props:    map[string]any{"usage": f.Mount},
			Critical: used >= 0.97,
			Code:     "disk_full",
			Args:     map[string]any{"mount": f.Mount, "pct": int(used * 100)},
		})
	}
	return out
}

// updateAlerts reads the package lists again only once they changed (a
// refresh, an install) or every few hours: it takes a second or two. False when they were never read.
func (w *Watcher) updateAlerts(ctx context.Context) ([]Alert, bool) {
	key := ""
	for _, p := range []string{"/var/lib/dpkg/status", "/var/lib/apt/lists", "/var/lib/rpm", "/var/cache/dnf", "/run/reboot-required"} {
		if st, err := os.Stat(p); err == nil {
			key += p + st.ModTime().String()
		}
	}
	if key == w.updatesKey && time.Since(w.updatesAt) < 6*time.Hour {
		return w.updates, true
	}
	info, err := sysmgr.ListUpdates(ctx)
	if err != nil {
		return w.updates, !w.updatesAt.IsZero()
	}
	var out []Alert
	if n := len(info.Updates); n > 0 {
		s := ""
		if n > 1 {
			s = "s"
		}
		out = append(out, Alert{ID: "updates:all", Text: fmt.Sprintf("%d update%s to install", n, s), App: "updates", Code: "updates_all", Args: map[string]any{"count": n}})
	}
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
		out = append(out, Alert{ID: "updates:security", Text: fmt.Sprintf("%d security update%s to install", security, s), App: "updates", Code: "updates_security", Args: map[string]any{"count": security}})
	}
	if info.RebootRequired {
		out = append(out, Alert{ID: "updates:reboot", Text: "Restart the server to finish updating", App: "updates", Code: "updates_reboot"})
	}
	w.updates, w.updatesKey, w.updatesAt = out, key, time.Now()
	return out, true
}

func hookID(u string) string {
	h := sha256.Sum256([]byte(u))
	return hex.EncodeToString(h[:8])
}

// deliver tells the webhook what changed since it was last told. When a
// delivery fails nothing is marked as sent, so the next check tries again.
func (w *Watcher) deliver(ctx context.Context) {
	w.mu.Lock()
	hook, rules, current, checked := w.hook, w.rules, w.current, !w.checkedAt.IsZero()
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
			a.Text = localized(hook.Lang, a)
			fresh = append(fresh, a)
		}
	}
	var gone []string
	for id, text := range sent.IDs {
		// a kind of alert turned off isn't resolved
		if !now[id] && rules.rule(id).On && !w.unsure(id) {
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
		if err = Send(ctx, hook, w.message(fresh, hook.Lang)); err == nil {
			delivered = true
			for _, a := range fresh {
				ids[a.ID] = a.Text
			}
		}
	}
	if err == nil && len(gone) > 0 {
		if hook.Resolved {
			err = Send(ctx, hook, w.resolved(gone, hook.Lang))
			delivered = delivered || err == nil
		}
		if err == nil {
			for id := range ids {
				if !now[id] && !w.unsure(id) {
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

func (w *Watcher) message(fresh []Alert, lang string) Message {
	m := Message{Host: w.host, Alerts: fresh, Link: w.link}
	for _, a := range fresh {
		m.Critical = m.Critical || a.Critical
	}
	if len(fresh) == 1 {
		args := map[string]any{"host": w.host, "text": fresh[0].Text}
		m.Title = say(lang, "msg.oneTitle", w.host+": "+fresh[0].Text, args)
		m.Text = say(lang, "msg.oneText", fresh[0].Text+" on "+w.host+".", args)
		return m
	}
	m.Title = say(lang, "msg.manyTitle", fmt.Sprintf("%s: %d things need your attention", w.host, len(fresh)), map[string]any{"host": w.host, "count": len(fresh)})
	lines := make([]string, len(fresh))
	for i, a := range fresh {
		lines[i] = "- " + a.Text
	}
	m.Text = strings.Join(lines, "\n")
	return m
}

func (w *Watcher) resolved(texts []string, lang string) Message {
	m := Message{Host: w.host, Resolved: true, Link: w.link, Alerts: []Alert{}}
	if len(texts) == 1 {
		args := map[string]any{"host": w.host, "text": texts[0]}
		m.Title = say(lang, "msg.resolvedTitle", w.host+": resolved", args)
		m.Text = say(lang, "msg.resolvedOne", "No longer a problem: "+texts[0]+".", args)
		return m
	}
	m.Title = say(lang, "msg.resolvedManyTitle", fmt.Sprintf("%s: %d problems resolved", w.host, len(texts)), map[string]any{"host": w.host, "count": len(texts)})
	lines := make([]string, len(texts))
	for i, t := range texts {
		lines[i] = "- " + t
	}
	m.Text = say(lang, "msg.resolvedMany", "No longer a problem:", nil) + "\n" + strings.Join(lines, "\n")
	return m
}

// unsure: just after a restart, an alert sent before may be missing only
// because its problem wasn't looked at for long enough yet, and later because
// the last check got no answer about it.
func (w *Watcher) unsure(id string) bool {
	if _, hot := w.heat[id]; hot {
		return true
	}
	for _, what := range w.missed {
		if covers(what, id) {
			return true
		}
	}
	return strings.HasPrefix(id, "pool:") && w.pools != nil && !w.pools.ready()
}
