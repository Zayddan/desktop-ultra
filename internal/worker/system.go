package worker

import (
	"errors"
	"net/http"
	"os"
	"strconv"

	"desktop-ultra/internal/sysmgr"
)

func sysErr(w http.ResponseWriter, err error) {
	if errors.Is(err, sysmgr.ErrNoSystemd) {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": err.Error(), "code": "no_systemd"})
		return
	}
	writeErr(w, err)
}

func (h *handler) services(w http.ResponseWriter, r *http.Request) {
	list, err := sysmgr.ListServices(r.Context())
	if err != nil {
		sysErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"services": list})
}

func (h *handler) service(w http.ResponseWriter, r *http.Request) {
	d, err := sysmgr.ServiceDetail(r.Context(), r.PathValue("name"))
	if err != nil {
		sysErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, d)
}

func (h *handler) serviceAction(w http.ResponseWriter, r *http.Request) {
	name, action := r.PathValue("name"), r.PathValue("action")
	if !sysmgr.ValidUnit(name) {
		writeErr(w, badRequest("invalid unit name"))
		return
	}
	err := h.adminCall(r.Context(), "unit-action", map[string]string{"unit": name, "action": action}, nil)
	if err != nil {
		sysErr(w, err)
		return
	}
	d, err := sysmgr.ServiceDetail(r.Context(), name)
	if err != nil {
		sysErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, d)
}

// unitSave answers with what the check found, when that kept it from saving.
func (h *handler) unitSave(w http.ResponseWriter, r *http.Request) {
	var e sysmgr.UnitEdit
	if !decode(w, r, &e) {
		return
	}
	e.Name = r.PathValue("name")
	problems := []string{}
	err := e.Validate()
	if err == nil {
		err = h.adminCall(r.Context(), "unit-save", e, &problems)
	}
	if err != nil {
		codedErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"problems": problems})
}

func (h *handler) unitDelete(w http.ResponseWriter, r *http.Request) {
	if err := h.adminCall(r.Context(), "unit-delete", map[string]string{"unit": r.PathValue("name")}, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// journal: read as the user; with administrative access, read as root so
// the whole system journal is visible.
func (h *handler) journal(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	jq := sysmgr.JournalQuery{
		Unit:     q.Get("unit"),
		Since:    q.Get("since"),
		Cursor:   q.Get("cursor"),
		Grep:     q.Get("grep"),
		Boot:     q.Get("boot") == "1",
		Priority: -1,
	}
	if p, err := strconv.Atoi(q.Get("priority")); err == nil {
		jq.Priority = p
	}
	jq.Lines, _ = strconv.Atoi(q.Get("lines"))

	if os.Geteuid() != 0 && h.admin.current() != nil {
		var res sysmgr.JournalResult
		if err := h.adminCall(r.Context(), "journal", jq, &res); err == nil {
			writeJSON(w, http.StatusOK, res)
			return
		}
	}
	res, err := sysmgr.Journal(r.Context(), jq)
	if err != nil {
		sysErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *handler) temps(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, sysmgr.ReadTemps(r.Context()))
}

func (h *handler) processes(w http.ResponseWriter, r *http.Request) {
	snap, err := h.sampler.Sample()
	if err != nil {
		sysErr(w, httpError{status: http.StatusNotImplemented, msg: err.Error()})
		return
	}
	snap.Processes = filterProcs(snap.Processes, r.URL.Query().Get("all") != "1")
	writeJSON(w, http.StatusOK, snap)
}

// process: GET /api/sys/processes/{pid} -> what it is, what started it and
// what it started.
func (h *handler) process(w http.ResponseWriter, r *http.Request) {
	pid, err := strconv.Atoi(r.PathValue("pid"))
	if err != nil {
		writeErr(w, badRequest("invalid pid"))
		return
	}
	snap, err := h.sampler.Sample()
	if err != nil {
		sysErr(w, httpError{status: http.StatusNotImplemented, msg: err.Error()})
		return
	}
	d, ok := sysmgr.DetailsOf(snap.Processes, pid)
	if !ok {
		writeErr(w, httpError{status: http.StatusNotFound, msg: "no such process"})
		return
	}
	writeJSON(w, http.StatusOK, d)
}

func filterProcs(ps []sysmgr.Process, mine bool) []sysmgr.Process {
	if !mine {
		return ps
	}
	uid := os.Getuid()
	out := ps[:0]
	for _, p := range ps {
		if p.UID == uid {
			out = append(out, p)
		}
	}
	return out
}

func (h *handler) signal(w http.ResponseWriter, r *http.Request) {
	pid, err := strconv.Atoi(r.PathValue("pid"))
	if err != nil {
		writeErr(w, badRequest("invalid pid"))
		return
	}
	var req struct{ Signal string }
	if err := readJSON(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	owner, err := sysmgr.ProcessOwner(pid)
	if err != nil {
		writeErr(w, httpError{status: http.StatusNotFound, msg: err.Error()})
		return
	}
	if owner == os.Getuid() {
		err = sysmgr.Signal(pid, req.Signal)
	} else {
		err = h.adminCall(r.Context(), "signal", map[string]any{"pid": pid, "signal": req.Signal}, nil)
	}
	if err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
