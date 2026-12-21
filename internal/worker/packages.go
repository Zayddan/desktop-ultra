package worker

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"desktop-ultra/internal/sysmgr"
)

// updates: GET /api/sys/updates -> what can be updated, and the last job.
func (h *handler) updates(w http.ResponseWriter, r *http.Request) {
	info, err := sysmgr.ListUpdates(r.Context())
	if err != nil {
		sysErr(w, err)
		return
	}
	info.Job, _ = sysmgr.PackageJobStatus(r.Context(), -1)
	writeJSON(w, http.StatusOK, info)
}

func (h *handler) installedPackages(w http.ResponseWriter, r *http.Request) {
	pkgs, err := sysmgr.InstalledPackages(r.Context())
	if err != nil {
		sysErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"manager": sysmgr.PackageManager(), "packages": pkgs})
}

func (h *handler) searchPackages(w http.ResponseWriter, r *http.Request) {
	pkgs, err := sysmgr.SearchPackages(r.Context(), r.URL.Query().Get("q"))
	if err != nil {
		writeErr(w, badRequest(err.Error()))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"packages": pkgs})
}

type packagesBody struct {
	Kind     string   `json:"kind"`
	Action   string   `json:"action"`
	Packages []string `json:"packages"`
}

func readPackagesBody(w http.ResponseWriter, r *http.Request) (*packagesBody, bool) {
	var b packagesBody
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&b); err != nil {
		writeErr(w, badRequest("invalid JSON"))
		return nil, false
	}
	for _, p := range b.Packages {
		if !sysmgr.ValidPackage(p) {
			writeErr(w, badCode("bad_package_name", "invalid package name"))
			return nil, false
		}
	}
	return &b, true
}

// planPackages: POST /api/sys/packages/plan {"action": "install"|"remove", "packages": [...]}
// -> what it would install, update and remove.
func (h *handler) planPackages(w http.ResponseWriter, r *http.Request) {
	b, ok := readPackagesBody(w, r)
	if !ok {
		return
	}
	var plan sysmgr.PackagePlan
	if err := h.adminCall(r.Context(), "packages-plan", map[string]any{"action": b.Action, "packages": b.Packages}, &plan); err != nil {
		sysErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, plan)
}

// startPackageJob: POST /api/sys/packages/jobs {"kind": ..., "packages": [...]}
// kind: refresh (check for updates), upgrade (update everything), update
// (update these packages), install, remove.
func (h *handler) startPackageJob(w http.ResponseWriter, r *http.Request) {
	b, ok := readPackagesBody(w, r)
	if !ok {
		return
	}
	if err := h.adminCall(r.Context(), "packages-job", map[string]any{"kind": b.Kind, "packages": b.Packages}, nil); err != nil {
		sysErr(w, err)
		return
	}
	j, _ := sysmgr.PackageJobStatus(r.Context(), -1)
	writeJSON(w, http.StatusOK, j)
}

// packageJob: GET /api/sys/packages/job?since=N -> the job, with its output
// from line N. The output (the journal of a system unit) is read as root
// when administrative access is unlocked; without it, only the status.
func (h *handler) packageJob(w http.ResponseWriter, r *http.Request) {
	since, _ := strconv.Atoi(r.URL.Query().Get("since"))
	since = max(since, 0)
	var j *sysmgr.PackageJob
	if err := h.adminCall(r.Context(), "packages-job-status", map[string]int{"since": since}, &j); err != nil {
		if !errors.Is(err, errAdminRequired) {
			sysErr(w, err)
			return
		}
		var lerr error
		if j, lerr = sysmgr.PackageJobStatus(r.Context(), since); lerr != nil {
			sysErr(w, lerr)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"job": j})
}

func (h *handler) reboot(w http.ResponseWriter, r *http.Request) {
	if err := h.adminCall(r.Context(), "reboot", struct{}{}, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
