package server

import (
	"net/http"
	"time"

	"desktop-ultra/internal/monitor"
)

func (s *server) historyGet(w http.ResponseWriter, r *http.Request) {
	if s.current(r) == nil {
		jsonErr(w, http.StatusUnauthorized, "not logged in")
		return
	}
	out, ok := s.history.Query(r.URL.Query().Get("range"), time.Now())
	if !ok {
		jsonErr(w, http.StatusBadRequest, "range: 1h, 24h or 7d")
		return
	}
	writeJSON(w, out)
}

func (s *server) alertsGet(w http.ResponseWriter, r *http.Request) {
	if s.current(r) == nil {
		jsonErr(w, http.StatusUnauthorized, "not logged in")
		return
	}
	list, checked := s.watcher.Current()
	if list == nil {
		list = []monitor.Alert{}
	}
	writeJSON(w, map[string]any{"alerts": list, "checked": checked, "webhook": s.watcher.Status()})
}
