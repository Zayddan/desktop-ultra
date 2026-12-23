package server

import (
	"net/http"
	"time"

	"desktop-ultra/internal/monitor"
	"desktop-ultra/internal/sysmgr"
)

func (s *server) historyGet(w http.ResponseWriter, r *http.Request) {
	if s.current(r) == nil {
		apiErr(w, http.StatusUnauthorized, "not_signed_in", "not logged in")
		return
	}
	out, ok := s.history.Query(r.URL.Query().Get("range"), time.Now())
	if !ok {
		apiErr(w, http.StatusBadRequest, "bad_range", "range: 1h, 24h or 7d")
		return
	}
	writeJSON(w, out)
}

func (s *server) alertsGet(w http.ResponseWriter, r *http.Request) {
	if s.current(r) == nil {
		apiErr(w, http.StatusUnauthorized, "not_signed_in", "not logged in")
		return
	}
	s.watcher.Refresh()
	list, at := s.watcher.Current()
	if list == nil {
		list = []monitor.Alert{}
	}
	var checkedAt int64
	if !at.IsZero() {
		checkedAt = at.UnixMilli()
	}
	writeJSON(w, map[string]any{"alerts": list, "checked": !at.IsZero(), "checkedAt": checkedAt, "rules": s.watcher.Rules(), "webhook": s.watcher.Status()})
}

// drivesGet: the drives' last known health, and the pools. Reading
// them needs root, which the daemon has and the session's worker doesn't.
func (s *server) drivesGet(w http.ResponseWriter, r *http.Request) {
	if s.current(r) == nil {
		apiErr(w, http.StatusUnauthorized, "not_signed_in", "not logged in")
		return
	}
	s.drives.Refresh()
	s.pools.Refresh()
	list, installed := s.drives.Current()
	if list == nil {
		list = []sysmgr.Drive{}
	}
	writeJSON(w, map[string]any{"drives": list, "installed": installed, "pools": s.pools.Current()})
}
