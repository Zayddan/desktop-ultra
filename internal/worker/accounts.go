package worker

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/netip"
	"os"
	"strconv"
	"time"

	"desktop-ultra/internal/config"
	"desktop-ultra/internal/monitor"
	"desktop-ultra/internal/sysmgr"
)

// Users & Groups, Network, Disks and Desktop Ultra's own settings.
// Reading works for everyone; changes go through the admin helper.

func (h *handler) isAdmin() bool { return os.Geteuid() == 0 || h.admin.current() != nil }

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(v); err != nil {
		writeErr(w, badRequest("invalid request"))
		return false
	}
	return true
}

func (h *handler) accounts(w http.ResponseWriter, r *http.Request) {
	users, groups, err := sysmgr.Accounts()
	if err != nil {
		sysErr(w, err)
		return
	}
	if h.isAdmin() {
		var shadow map[string]sysmgr.ShadowInfo
		if h.adminCall(r.Context(), "accounts-shadow", nil, &shadow) == nil {
			for i := range users {
				if s, ok := shadow[users[i].Name]; ok {
					users[i].Shadow = &s
				}
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"users": users, "groups": groups, "shells": sysmgr.Shells(),
		"adminGroup": sysmgr.AdminGroup(), "me": h.env.User,
	})
}

func (h *handler) userCreate(w http.ResponseWriter, r *http.Request) {
	var u sysmgr.UserSpec
	if !decode(w, r, &u) {
		return
	}
	if err := h.adminCall(r.Context(), "user-create", u, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) userChange(w http.ResponseWriter, r *http.Request) {
	var c sysmgr.UserChange
	if !decode(w, r, &c) {
		return
	}
	c.Name = r.PathValue("name")
	if err := h.adminCall(r.Context(), "user-change", c, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) userDelete(w http.ResponseWriter, r *http.Request) {
	args := map[string]any{"name": r.PathValue("name"), "removeHome": r.URL.Query().Get("removeHome") == "1"}
	if err := h.adminCall(r.Context(), "user-delete", args, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) groupCreate(w http.ResponseWriter, r *http.Request) {
	var a struct{ Name string }
	if !decode(w, r, &a) {
		return
	}
	if err := h.adminCall(r.Context(), "group-create", a, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) groupDelete(w http.ResponseWriter, r *http.Request) {
	if err := h.adminCall(r.Context(), "group-delete", map[string]string{"name": r.PathValue("name")}, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) groupMembers(w http.ResponseWriter, r *http.Request) {
	var a struct{ Members []string }
	if !decode(w, r, &a) {
		return
	}
	if a.Members == nil {
		a.Members = []string{}
	}
	args := map[string]any{"name": r.PathValue("name"), "members": a.Members}
	if err := h.adminCall(r.Context(), "group-members", args, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) network(w http.ResponseWriter, r *http.Request) {
	info, err := sysmgr.Network()
	if err != nil {
		sysErr(w, err)
		return
	}
	out := map[string]any{"info": info, "admin": h.isAdmin()}
	var ports []sysmgr.Port
	if h.isAdmin() && h.adminCall(r.Context(), "ports", nil, &ports) == nil {
		out["ports"] = ports
	} else {
		out["ports"] = sysmgr.ListeningPorts() // owners: own processes only
	}
	if h.isAdmin() {
		var fw sysmgr.Firewall
		if h.adminCall(r.Context(), "firewall", map[string]any{"keep": keepPorts(r.URL.Query().Get("port"), r.URL.Query().Get("tunnel") == "true")}, &fw) == nil {
			out["firewall"] = fw
		}
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handler) setHostname(w http.ResponseWriter, r *http.Request) {
	var a struct{ Name string }
	if !decode(w, r, &a) {
		return
	}
	if err := h.adminCall(r.Context(), "hostname", a, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) clock(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, sysmgr.ServerClock(r.Context()))
}

func (h *handler) timeZones(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"zones": sysmgr.TimeZones(r.Context())})
}

func (h *handler) setTimeZone(w http.ResponseWriter, r *http.Request) {
	var a struct{ Zone string }
	if !decode(w, r, &a) {
		return
	}
	if err := h.adminCall(r.Context(), "timezone", a, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) disks(w http.ResponseWriter, r *http.Request) {
	fs, err := sysmgr.Filesystems()
	if err != nil {
		sysErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"filesystems": fs, "devices": sysmgr.BlockDevices(r.Context()), "boot": sysmgr.BootMounts(), "shares": sysmgr.ShareHelpers()})
}

// usage counts as root when administrative access is unlocked, so that
// every folder is seen; otherwise with the user's own rights
func (h *handler) usage(w http.ResponseWriter, r *http.Request) {
	p, err := absPath(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	var u *sysmgr.Usage
	if os.Geteuid() == 0 || h.admin.current() != nil {
		err = h.adminCall(ctx, "usage", map[string]string{"path": p}, &u)
	} else {
		u, err = sysmgr.DirUsage(ctx, p)
	}
	if err != nil {
		sysErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, u)
}

// dockerNets is where a proxy in a container comes from (the installer opens
// the port to the same range).
const dockerNets = "172.16.0.0/12"

// keepPorts are the ports the firewall must leave open: the one this browser
// came through (a proxy's), and the server's own when it is the way in.
// Behind a proxy on this machine it listens on loopback, which the firewall
// doesn't filter; behind one in Docker, only Docker's networks need it.
// Through an SSH tunnel, SSH is the way in too.
func keepPorts(browser string, tunnel bool) []sysmgr.KeepPort {
	var out []sysmgr.KeepPort
	if host, p, err := net.SplitHostPort(os.Getenv("DU_LISTEN")); err == nil {
		if n, err := strconv.Atoi(p); err == nil {
			ip, _ := netip.ParseAddr(host)
			switch {
			case ip.IsLoopback() || host == "localhost":
			case os.Getenv("DU_BEHIND_PROXY") != "":
				out = append(out, sysmgr.KeepPort{Port: n, From: dockerNets})
			default:
				out = append(out, sysmgr.KeepPort{Port: n})
			}
		}
	}
	if n, err := strconv.Atoi(browser); err == nil {
		out = append(out, sysmgr.KeepPort{Port: n})
	}
	if tunnel {
		out = append(out, sysmgr.KeepPort{SSH: true})
	}
	return out
}

func (h *handler) firewallAdd(w http.ResponseWriter, r *http.Request) {
	var a struct {
		sysmgr.FwChange
		BrowserPort string `json:"browserPort"`
		Tunnel      bool   `json:"tunnel"`
	}
	if !decode(w, r, &a) {
		return
	}
	if err := h.adminCall(r.Context(), "firewall-add", map[string]any{"rule": a.FwChange, "keep": keepPorts(a.BrowserPort, a.Tunnel)}, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) firewallRemove(w http.ResponseWriter, r *http.Request) {
	var a struct {
		ID          string `json:"id"`
		BrowserPort string `json:"browserPort"`
		Tunnel      bool   `json:"tunnel"`
	}
	if !decode(w, r, &a) {
		return
	}
	if err := h.adminCall(r.Context(), "firewall-remove", map[string]any{"id": a.ID, "keep": keepPorts(a.BrowserPort, a.Tunnel)}, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) firewallEnable(w http.ResponseWriter, r *http.Request) {
	var a struct {
		On          bool   `json:"on"`
		BrowserPort string `json:"browserPort"`
		Tunnel      bool   `json:"tunnel"`
	}
	if !decode(w, r, &a) {
		return
	}
	if err := h.adminCall(r.Context(), "firewall-enable", map[string]any{"on": a.On, "keep": keepPorts(a.BrowserPort, a.Tunnel)}, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) duSettings(w http.ResponseWriter, r *http.Request) {
	var s config.Settings
	if !decode(w, r, &s) {
		return
	}
	if err := s.Validate(); err != nil {
		writeErr(w, badRequest(err.Error()))
		return
	}
	path := os.Getenv("DU_CONFIG")
	if path == "" {
		writeErr(w, badCode("settings_mode", "settings can't be changed in this mode"))
		return
	}
	var res map[string]any
	args := map[string]any{"path": path, "unit": os.Getenv("DU_UNIT"), "settings": s}
	if err := h.adminCall(r.Context(), "du-settings", args, &res); err != nil {
		sysErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *handler) alertsWebhook(w http.ResponseWriter, r *http.Request) {
	var a struct {
		URL      string `json:"url"`
		Format   string `json:"format"`
		Resolved bool   `json:"resolved"`
		Template string `json:"template"`
		Headers  string `json:"headers"`
		Clear    bool   `json:"clear"`
		Lang     string `json:"lang"`
	}
	if !decode(w, r, &a) {
		return
	}
	path := os.Getenv("DU_CONFIG")
	if path == "" {
		writeErr(w, badCode("alerts_mode", "alerts can't be set up in this mode"))
		return
	}
	args := map[string]any{"path": path, "clear": a.Clear, "webhook": monitor.Webhook{URL: a.URL, Format: a.Format, Resolved: a.Resolved, Template: a.Template, Headers: a.Headers, Lang: a.Lang}}
	if err := h.adminCall(r.Context(), "alerts-webhook", args, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) alertsTest(w http.ResponseWriter, r *http.Request) {
	var a struct {
		URL      string `json:"url"`
		Format   string `json:"format"`
		Template string `json:"template"`
		Headers  string `json:"headers"`
		Lang     string `json:"lang"`
	}
	if !decode(w, r, &a) {
		return
	}
	path := os.Getenv("DU_CONFIG")
	if path == "" {
		writeErr(w, badCode("alerts_mode", "alerts can't be set up in this mode"))
		return
	}
	args := map[string]any{"path": path, "webhook": monitor.Webhook{URL: a.URL, Format: a.Format, Template: a.Template, Headers: a.Headers, Lang: a.Lang}}
	if err := h.adminCall(r.Context(), "alerts-test", args, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) alertRules(w http.ResponseWriter, r *http.Request) {
	var rules monitor.Rules
	if !decode(w, r, &rules) {
		return
	}
	if err := rules.Validate(); err != nil {
		writeErr(w, badRequest(err.Error()))
		return
	}
	path := os.Getenv("DU_CONFIG")
	if path == "" {
		writeErr(w, badCode("alerts_mode", "alerts can't be set up in this mode"))
		return
	}
	if err := h.adminCall(r.Context(), "alerts-rules", map[string]any{"path": path, "rules": rules}, nil); err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// alertWebhookSecrets: the custom message and headers, which may hold
// tokens, so only with administrative access.
func (h *handler) alertWebhookSecrets(w http.ResponseWriter, r *http.Request) {
	path := os.Getenv("DU_CONFIG")
	if path == "" {
		writeErr(w, badCode("alerts_mode", "alerts can't be set up in this mode"))
		return
	}
	var out map[string]string
	if err := h.adminCall(r.Context(), "alerts-webhook-get", map[string]any{"path": path}, &out); err != nil {
		sysErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handler) auditLog(w http.ResponseWriter, r *http.Request) {
	var out json.RawMessage
	if err := h.adminCall(r.Context(), "audit-log", nil, &out); err != nil {
		sysErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

func (h *handler) sshLogins(w http.ResponseWriter, r *http.Request) {
	var out json.RawMessage
	if err := h.adminCall(r.Context(), "ssh-logins", nil, &out); err != nil {
		sysErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}
