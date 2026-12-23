package worker

import (
	"errors"
	"net/http"
	"os"
	"regexp"
	"slices"
	"strings"

	"desktop-ultra/internal/sysmgr"
)

// mountErr gives the errors people meet a code, for their own language.
func mountErr(w http.ResponseWriter, err error) {
	var he httpError
	if errors.As(err, &he) && he.code == "" {
		for code, e := range map[string]error{
			"mount_point": sysmgr.ErrMountPoint, "mount_not_empty": sysmgr.ErrMountUsed, "mount_taken": sysmgr.ErrMountTaken,
			"mount_saved": sysmgr.ErrMountSaved, "share_helper": sysmgr.ErrShareHelper,
		} {
			if he.msg == e.Error() {
				err = badCode(code, he.msg)
			}
		}
		if names, ok := strings.CutPrefix(he.msg, sysmgr.BusyPrefix); ok {
			err = badCode("mount_busy", he.msg, "names", names)
		}
		if code := shareError(he.msg); code != "" {
			err = badCode(code, he.msg)
		}
	}
	sysErr(w, err)
}

var smbError = regexp.MustCompile(`mount error\((\d+)\)`)

// shareError is what the words of mount.cifs and mount.nfs come down to.
func shareError(msg string) string {
	has := func(list ...string) bool {
		return slices.ContainsFunc(list, func(s string) bool { return strings.Contains(msg, s) })
	}
	if m := smbError.FindStringSubmatch(msg); m != nil {
		switch m[1] {
		case "13", "126", "127", "128", "129":
			return "share_denied"
		case "2", "6":
			return "share_not_found"
		case "11", "101", "110", "111", "112", "113", "115":
			return "share_unreachable"
		}
	}
	switch {
	case has("could not resolve address", "Failed to resolve server", "mount.nfs: Connection refused", "mount.nfs: Connection timed out", "mount.nfs: No route to host", "no answer in time"):
		return "share_unreachable"
	case has("access denied by server"):
		return "nfs_denied"
	case has("mount.nfs: mounting") && has("No such file or directory"):
		return "share_not_found"
	}
	return ""
}

func (h *handler) mountDrive(w http.ResponseWriter, r *http.Request) {
	var m sysmgr.MountDrive
	if !decode(w, r, &m) {
		return
	}
	m.UID, m.GID = os.Getuid(), os.Getgid()
	h.mountCall(w, r, "mount-drive", m)
}

func (h *handler) mountShare(w http.ResponseWriter, r *http.Request) {
	var s sysmgr.Share
	if !decode(w, r, &s) {
		return
	}
	s.UID, s.GID = os.Getuid(), os.Getgid()
	h.mountCall(w, r, "mount-share", s)
}

func (h *handler) mountAction(w http.ResponseWriter, r *http.Request) {
	op, ok := map[string]string{"mount": "mount-saved", "unmount": "unmount", "boot": "mount-boot"}[r.PathValue("action")]
	if !ok {
		writeErr(w, badRequest("unknown action"))
		return
	}
	var a struct {
		Mount  string `json:"mount"`
		Forget bool   `json:"forget"`
		Boot   bool   `json:"boot"`
	}
	if !decode(w, r, &a) {
		return
	}
	h.mountCall(w, r, op, map[string]any{"mount": a.Mount, "forget": a.Forget, "boot": a.Boot, "uid": os.Getuid(), "gid": os.Getgid()})
}

func (h *handler) mountCall(w http.ResponseWriter, r *http.Request, op string, args any) {
	if err := h.adminCall(r.Context(), op, args, nil); err != nil {
		mountErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
