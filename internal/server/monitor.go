package server

import (
	"net/http"
	"time"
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
