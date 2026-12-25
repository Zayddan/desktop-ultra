package worker

import (
	"errors"
	"net/http"
	"os"

	"desktop-ultra/internal/sysmgr"
)

// codedErr gives an error its code, also when it comes back from the
// administrative helper as words only.
func codedErr(w http.ResponseWriter, err error) {
	var ce *sysmgr.CodedError
	var he httpError
	switch {
	case errors.As(err, &ce):
		err = codedError(http.StatusBadRequest, ce.Code, ce.Msg, ce.Args)
	case errors.As(err, &he):
		for _, known := range []error{sysmgr.ErrCronChanged, sysmgr.ErrUnitExists, sysmgr.ErrUnitChanged} {
			if he.msg == known.Error() && errors.As(known, &ce) {
				err = badCode(ce.Code, he.msg)
			}
		}
	}
	sysErr(w, err)
}

// tasks: everything on a schedule. Other accounts' crontabs only show with
// administrative access.
func (h *handler) tasks(w http.ResponseWriter, r *http.Request) {
	list, err := sysmgr.ListTimers(r.Context())
	if err != nil && !errors.Is(err, sysmgr.ErrNoSystemd) {
		sysErr(w, err)
		return
	}
	systemd := err == nil
	var cron []sysmgr.Task
	all := h.isAdmin() && h.adminCall(r.Context(), "crontabs", nil, &cron) == nil
	if !all {
		cron = sysmgr.OwnCrontab(r.Context(), h.env.User)
	}
	list = append(append(list, cron...), sysmgr.SystemCron()...)
	if list == nil {
		list = []sysmgr.Task{}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"tasks": list, "zone": sysmgr.ServerZone(r.Context()), "me": h.env.User, "allCrontabs": all, "systemd": systemd,
	})
}

func (h *handler) taskPreview(w http.ResponseWriter, r *http.Request) {
	next, err := sysmgr.SchedulePreview(r.URL.Query().Get("schedule"), 3)
	if err != nil {
		codedErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"next": next})
}

func (h *handler) taskSave(w http.ResponseWriter, r *http.Request) {
	var d sysmgr.TaskDef
	if !decode(w, r, &d) {
		return
	}
	// here for the error's code, and again as root
	if err := d.Validate(); err != nil {
		codedErr(w, err)
		return
	}
	var id string
	if err := h.adminCall(r.Context(), "task-save", d, &id); err != nil {
		codedErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"id": id})
}

func (h *handler) taskAction(w http.ResponseWriter, r *http.Request) {
	op, ok := map[string]string{"run": "task-run", "stop": "task-stop", "on": "task-on", "off": "task-off", "delete": "task-delete"}[r.PathValue("action")]
	if !ok {
		writeErr(w, badRequest("unknown action"))
		return
	}
	if err := h.adminCall(r.Context(), op, map[string]string{"id": r.PathValue("id")}, nil); err != nil {
		codedErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// cronChange: the user's own crontab needs no administrative access.
func (h *handler) cronChange(w http.ResponseWriter, r *http.Request) {
	var c sysmgr.CronChange
	if !decode(w, r, &c) {
		return
	}
	err := c.Validate()
	if err == nil {
		if c.Account == h.env.User && os.Geteuid() != 0 {
			err = sysmgr.ChangeCron(r.Context(), c, true)
		} else {
			err = h.adminCall(r.Context(), "cron-change", c, nil)
		}
	}
	if err != nil {
		codedErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
