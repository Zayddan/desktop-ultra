// Package config is Desktop Ultra's settings file (default
// /etc/desktop-ultra/config.json), edited from the Settings app.
//
// Changing how the daemon is reached can lock everyone out (wrong port,
// proxy mode without a proxy…), so a change is applied like a display
// setting: the previous file is kept, the daemon restarts with the new one,
// and unless someone confirms it from a browser within ConfirmWindow — or
// if the daemon can't even start with it — the previous file comes back.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"desktop-ultra/internal/safefile"
)

const (
	DefaultPath   = "/etc/desktop-ultra/config.json"
	ConfirmWindow = 3 * time.Minute
	// DefaultCatalog lists community apps (Apps › Discover); "none" hides it
	DefaultCatalog = "https://raw.githubusercontent.com/Zayddan/desktop-ultra-apps/main/index.json"
	// DockerNetworks is the address range Docker gives its networks by
	// default (docker0 is 172.17.0.0/16, compose networks 172.18+).
	DockerNetworks = "172.16.0.0/12"
)

// Settings are the daemon options that can live in the file. Command-line
// flags given explicitly take precedence (shown as locked in the app).
type Settings struct {
	Listen         string `json:"listen,omitempty"`
	PublicURL      string `json:"publicUrl,omitempty"`
	BehindProxy    bool   `json:"behindProxy,omitempty"`
	TrustedProxies string `json:"trustedProxies,omitempty"`
	TLSCert        string `json:"tlsCert,omitempty"`
	TLSKey         string `json:"tlsKey,omitempty"`
	IdleTimeout    int    `json:"idleTimeoutMinutes,omitempty"`
	AllowRoot      bool   `json:"allowRoot,omitempty"`
	NoSignInLinks  bool   `json:"noSignInLinks,omitempty"`
	// PasswordSignIn: "" or "ssh" (as SSH allows it for the account),
	// "always" or "never"
	PasswordSignIn string `json:"passwordSignIn,omitempty"`
	AppCatalog     string `json:"appCatalog,omitempty"`
}

// Load reads the file; a missing file is empty settings.
func Load(path string) (Settings, error) {
	var s Settings
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return s, err
	}
	if err := json.Unmarshal(b, &s); err != nil {
		return s, fmt.Errorf("%s: %w", path, err)
	}
	return s, nil
}

// ParseTrustedProxies reads a comma-separated list of IPs and CIDRs; the
// word "docker" stands for DockerNetworks.
func ParseTrustedProxies(list string) ([]netip.Prefix, error) {
	var out []netip.Prefix
	for _, f := range strings.Split(list, ",") {
		f = strings.TrimSpace(f)
		switch {
		case f == "":
			continue
		case strings.EqualFold(f, "docker"):
			f = DockerNetworks
		}
		if strings.Contains(f, "/") {
			p, err := netip.ParsePrefix(f)
			if err != nil {
				return nil, fmt.Errorf("trusted proxy %q: %w", f, err)
			}
			out = append(out, p.Masked())
			continue
		}
		a, err := netip.ParseAddr(f)
		if err != nil {
			return nil, fmt.Errorf("trusted proxy %q: %w", f, err)
		}
		a = a.Unmap()
		out = append(out, netip.PrefixFrom(a, a.BitLen()))
	}
	return out, nil
}

// Validate checks the settings without touching the system (paths are
// checked by CheckFiles, as root).
func (s Settings) Validate() error {
	if s.Listen != "" {
		host, port, err := net.SplitHostPort(s.Listen)
		if err != nil {
			return errors.New("listen address: use host:port, e.g. :8443 or 127.0.0.1:8443")
		}
		if host != "" && net.ParseIP(host) == nil {
			return errors.New("listen address: the host must be an IP address (or empty for all)")
		}
		var p int
		if _, err := fmt.Sscanf(port, "%d", &p); err != nil || p < 1 || p > 65535 {
			return errors.New("listen address: invalid port")
		}
	}
	if s.PublicURL != "" {
		u, err := url.Parse(s.PublicURL)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.User != nil {
			return errors.New("public address: use https://name[:port], without a path")
		}
	}
	if s.BehindProxy {
		if s.PublicURL == "" {
			return errors.New("behind a reverse proxy, the public address is required")
		}
		if strings.TrimSpace(s.TrustedProxies) == "" {
			return errors.New("behind a reverse proxy, at least one trusted proxy address is required")
		}
	}
	if s.TrustedProxies != "" {
		if _, err := ParseTrustedProxies(s.TrustedProxies); err != nil {
			return err
		}
	}
	switch s.PasswordSignIn {
	case "", "ssh", "always", "never":
	default:
		return errors.New("password sign-in: ssh, always or never")
	}
	if s.AppCatalog != "" && s.AppCatalog != "none" && !strings.HasPrefix(s.AppCatalog, "https://") {
		return errors.New("app catalog: an https:// address")
	}
	if (s.TLSCert == "") != (s.TLSKey == "") {
		return errors.New("give both the certificate and its key, or neither")
	}
	for _, p := range []string{s.TLSCert, s.TLSKey} {
		if p != "" && !strings.HasPrefix(p, "/") {
			return errors.New("certificate and key: use absolute paths")
		}
	}
	if s.IdleTimeout != 0 && (s.IdleTimeout < 5 || s.IdleTimeout > 7*24*60) {
		return errors.New("idle timeout: between 5 minutes and 7 days")
	}
	return nil
}

// CheckFiles verifies the certificate files exist (run as root).
func (s Settings) CheckFiles() error {
	for _, p := range []string{s.TLSCert, s.TLSKey} {
		if p == "" {
			continue
		}
		if st, err := os.Stat(p); err != nil || st.IsDir() {
			return fmt.Errorf("%s: not found", p)
		}
	}
	return nil
}

func prevPath(path string) string    { return path + ".prev" }
func pendingPath(path string) string { return path + ".pending" }

func writeAtomic(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return safefile.Write(path, data, 0o644)
}

// Apply saves new settings, keeping the current ones to come back to.
func Apply(path string, s Settings, by string) error {
	if err := s.Validate(); err != nil {
		return err
	}
	if err := s.CheckFiles(); err != nil {
		return err
	}
	// keep the confirmed settings: if a change is already pending, its
	// .prev is still the last good file
	if !Pending(path) {
		old, err := os.ReadFile(path)
		if errors.Is(err, os.ErrNotExist) {
			old = []byte("{}\n")
		} else if err != nil {
			return err
		}
		if err := writeAtomic(prevPath(path), old); err != nil {
			return err
		}
	}
	// marked before it is made: a change that isn't marked never comes back
	already := Pending(path)
	m, _ := json.Marshal(map[string]any{"by": by, "at": time.Now().UTC()})
	if err := writeAtomic(pendingPath(path), m); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(s, "", "  ")
	if err := writeAtomic(path, append(b, '\n')); err != nil {
		if !already {
			Confirm(path)
		}
		return err
	}
	return nil
}

func Pending(path string) bool {
	_, err := os.Stat(pendingPath(path))
	return err == nil
}

// PendingBy is the user who made the pending change ("" if unknown).
func PendingBy(path string) string {
	b, err := os.ReadFile(pendingPath(path))
	if err != nil {
		return ""
	}
	var m struct{ By string }
	json.Unmarshal(b, &m)
	return m.By
}

func Confirm(path string) error {
	if err := os.Remove(pendingPath(path)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	os.Remove(prevPath(path))
	return nil
}

func Revert(path string) error {
	old, err := os.ReadFile(prevPath(path))
	if err != nil {
		return fmt.Errorf("no previous settings to restore: %w", err)
	}
	if err := writeAtomic(path, old); err != nil {
		return err
	}
	os.Remove(prevPath(path))
	return os.Remove(pendingPath(path))
}

// Unit is the systemd unit this process runs in ("" outside systemd).
func Unit() string {
	b, err := os.ReadFile("/proc/self/cgroup")
	if err != nil {
		return ""
	}
	for _, l := range strings.Split(string(b), "\n") {
		parts := strings.Split(l, "/")
		for i := len(parts) - 1; i >= 0; i-- {
			if strings.HasSuffix(parts[i], ".service") {
				return parts[i]
			}
		}
	}
	return ""
}
