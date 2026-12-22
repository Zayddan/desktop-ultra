package server

import (
	"log"
	"net"
	"net/http"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	"desktop-ultra/internal/config"
)

// Settings app, daemon side: what is in effect, and the confirmation of a
// change (applying one goes through the admin helper, which writes the
// file and restarts the service).

// flag name -> settings field, to show what the command line overrides
var lockedField = map[string]string{
	"listen": "listen", "public-url": "publicUrl", "behind-proxy": "behindProxy",
	"trusted-proxies": "trustedProxies", "tls-cert": "tls", "tls-key": "tls", "no-tls": "behindProxy",
	"idle-timeout": "idleTimeoutMinutes", "app-catalog": "appCatalog", "allow-root": "allowRoot", "link-socket": "noSignInLinks",
	"password-sign-in": "passwordSignIn",
}

type pendingState struct {
	mu    sync.Mutex
	until time.Time
}

func (p *pendingState) left() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.until.IsZero() {
		return 0
	}
	return max(1, int(time.Until(p.until).Seconds()))
}

// watchPending reverts unconfirmed settings after the confirmation window.
func (s *server) watchPending() {
	if !s.cfg.Pending {
		return
	}
	s.pending.mu.Lock()
	s.pending.until = time.Now().Add(config.ConfirmWindow)
	s.pending.mu.Unlock()
	log.Printf("new settings: confirm them in the app within %s, or the previous ones come back", config.ConfirmWindow)
	go func() {
		time.Sleep(config.ConfirmWindow)
		if config.Pending(s.cfg.ConfigPath) {
			s.revertAndExit("not confirmed in time")
		}
	}()
}

func (s *server) revertAndExit(why string) {
	log.Printf("restoring the previous settings (%s)", why)
	if err := config.Revert(s.cfg.ConfigPath); err != nil {
		log.Printf("restore: %v", err)
	}
	s.sessions.closeAll()
	os.Exit(1) // systemd restarts us (Restart=on-failure) with the old file
}

func (s *server) effectiveSettings() config.Settings {
	var tp []string
	for _, p := range s.cfg.TrustedProxies {
		switch {
		case p.String() == config.DockerNetworks:
			tp = append(tp, "docker")
		case p.IsSingleIP():
			tp = append(tp, p.Addr().String())
		default:
			tp = append(tp, p.String())
		}
	}
	return config.Settings{
		Listen: s.cfg.Listen, PublicURL: s.cfg.PublicURL, BehindProxy: s.cfg.BehindProxy,
		TrustedProxies: strings.Join(tp, ","), TLSCert: s.cfg.TLSCert, TLSKey: s.cfg.TLSKey,
		IdleTimeout: int(s.cfg.IdleTimeout / time.Minute), AllowRoot: s.cfg.AllowRoot,
		NoSignInLinks:  s.cfg.LinkSocket == "",
		PasswordSignIn: map[string]string{PasswordAlways: PasswordAlways, PasswordNever: PasswordNever}[s.cfg.PasswordSignIn],
		AppCatalog:     s.cfg.AppCatalog,
	}
}

func dockerBridge() string {
	i, err := net.InterfaceByName("docker0")
	if err != nil {
		return ""
	}
	addrs, _ := i.Addrs()
	for _, a := range addrs {
		if n, ok := a.(*net.IPNet); ok && n.IP.To4() != nil {
			return n.IP.String()
		}
	}
	return ""
}

func (s *server) settingsGet(w http.ResponseWriter, r *http.Request) {
	sess := s.current(r)
	if sess == nil {
		apiErr(w, http.StatusUnauthorized, "not_signed_in", "not logged in")
		return
	}
	locked := map[string]bool{}
	for _, f := range s.cfg.Locked {
		if k := lockedField[f]; k != "" {
			locked[k] = true
		}
	}
	lk := []string{}
	for k := range locked {
		lk = append(lk, k)
	}
	sort.Strings(lk)
	writeJSON(w, map[string]any{
		"settings":       s.effectiveSettings(),
		"sshPassword":    sshPasswordState(r.Context(), sess.user.Name, s.clientIP(r)),
		"locked":         lk,
		"configPath":     s.cfg.ConfigPath,
		"unit":           config.Unit(),
		"pendingSeconds": s.pending.left(),
		"pendingBy":      config.PendingBy(s.cfg.ConfigPath),
		"dockerBridge":   dockerBridge(),
		"version":        s.cfg.Version,
		"dev":            s.cfg.Dev,
	})
}

// settingsConfirm keeps (POST …/confirm) or drops (POST …/revert) a
// pending change: the administrator who made it (or root) answers.
func (s *server) settingsConfirm(w http.ResponseWriter, r *http.Request) {
	sess := s.current(r)
	if sess == nil {
		apiErr(w, http.StatusUnauthorized, "not_signed_in", "not logged in")
		return
	}
	if r.Header.Get(csrfHeader) == "" {
		apiErr(w, http.StatusForbidden, "csrf", "missing CSRF header")
		return
	}
	if !config.Pending(s.cfg.ConfigPath) {
		apiErr(w, http.StatusConflict, "no_pending_change", "no change is waiting for confirmation")
		return
	}
	if by := config.PendingBy(s.cfg.ConfigPath); sess.user.UID != "0" && by != sess.user.Name {
		if by == "" {
			apiErr(w, http.StatusForbidden, "change_by_root", "root made this change: root confirms it")
		} else {
			apiErr(w, http.StatusForbidden, "change_by_other", by+" made this change: they confirm it", "user", by)
		}
		return
	}
	if r.PathValue("action") == "revert" {
		log.Printf("settings change reverted by %s", sess.user.Name)
		w.WriteHeader(http.StatusNoContent)
		go func() {
			time.Sleep(300 * time.Millisecond)
			s.revertAndExit("reverted by " + sess.user.Name)
		}()
		return
	}
	if err := config.Confirm(s.cfg.ConfigPath); err != nil {
		jsonErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.pending.mu.Lock()
	s.pending.until = time.Time{}
	s.pending.mu.Unlock()
	log.Printf("new settings confirmed by %s", sess.user.Name)
	w.WriteHeader(http.StatusNoContent)
}
