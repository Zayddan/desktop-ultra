package worker

import (
	"encoding/json"
	"net/http"
	"strconv"
	"sync"
	"time"

	"desktop-ultra/internal/selfupdate"
	"desktop-ultra/internal/sysmgr"
)

// Version is this binary's version, set by main.
var Version = "dev"

var latest struct {
	sync.Mutex
	rel     *selfupdate.Release
	err     string
	checked time.Time // the last answer
	next    time.Time
}

// duUpdate: GET /api/sys/du-update[?refresh=1] -> the installed version, the
// latest release (asked from GitHub at most every hour: the desktop asks each
// time it opens) and the last update job.
func (h *handler) duUpdate(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{"current": Version, "dev": selfupdate.IsDev(Version)}
	if !selfupdate.IsDev(Version) {
		latest.Lock()
		if time.Now().After(latest.next) || r.URL.Query().Get("refresh") == "1" {
			rel, err := selfupdate.Latest(r.Context())
			switch {
			case err == nil:
				latest.rel, latest.err, latest.checked = rel, "", time.Now()
				latest.next = latest.checked.Add(time.Hour)
			case r.Context().Err() == nil: // or the page was closed
				latest.err, latest.next = err.Error(), time.Now().Add(5*time.Minute)
			}
		}
		if latest.rel != nil {
			out["latest"] = latest.rel
			out["newer"] = selfupdate.Newer(latest.rel.Version, Version)
		}
		if latest.err != "" {
			out["error"] = latest.err
		}
		if !latest.checked.IsZero() {
			out["checked"] = latest.checked.UnixMilli()
		}
		latest.Unlock()
	}
	var job *sysmgr.UnitJob
	since, _ := strconv.Atoi(r.URL.Query().Get("since"))
	if !r.URL.Query().Has("since") {
		since = -1
	}
	if err := h.adminCall(r.Context(), "du-update-status", map[string]int{"Since": since}, &job); err == nil && job != nil {
		out["job"] = job
	}
	writeJSON(w, http.StatusOK, out)
}

// startDuUpdate: POST /api/sys/du-update {"version": "1.2.0"} -> installs it as
// root, in its own systemd unit: the service restarts at the end.
func (h *handler) startDuUpdate(w http.ResponseWriter, r *http.Request) {
	var b struct{ Version string }
	if err := json.NewDecoder(r.Body).Decode(&b); err != nil || !selfupdate.ValidVersion(b.Version) {
		writeErr(w, badRequest("version expected"))
		return
	}
	if err := h.adminCall(r.Context(), "du-update", map[string]string{"Version": b.Version}, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
