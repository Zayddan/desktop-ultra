package server

import (
	"desktop-ultra/internal/config"
	"log"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"sync"
)

// Reverse proxy mode (-behind-proxy): the daemon speaks plain HTTP to a TLS
// proxy (nginx, Caddy, Traefik…) and only accepts connections from it. The
// client's address then comes from X-Forwarded-For, which is trusted only
// when the connection comes from one of the trusted proxies, so a client
// can't fake its address to dodge the login rate limit.

const DockerNetworks = config.DockerNetworks

var ParseTrustedProxies = config.ParseTrustedProxies

func (s *server) trusted(a netip.Addr) bool {
	a = a.Unmap()
	for _, p := range s.cfg.TrustedProxies {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

func remoteAddr(r *http.Request) netip.Addr {
	ap, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil {
		return netip.Addr{}
	}
	return ap.Addr().Unmap()
}

// clientIP is the address of the user's browser: the connection's peer, or
// behind a trusted proxy the last X-Forwarded-For entry, the one the proxy
// itself wrote. Entries further left come from the client and are never
// used, even when the last one looks like a trusted address (Docker can
// show every client as its gateway, 172.x): one proxy hop, no spoofing.
func (s *server) clientIP(r *http.Request) string {
	if !s.cfg.BehindProxy {
		host, _, err := net.SplitHostPort(r.RemoteAddr)
		if err != nil {
			return r.RemoteAddr
		}
		return host
	}
	remote := remoteAddr(r)
	if !s.trusted(remote) {
		return remote.String()
	}
	hops := strings.Split(strings.Join(r.Header.Values("X-Forwarded-For"), ","), ",")
	if a, err := netip.ParseAddr(strings.TrimSpace(hops[len(hops)-1])); err == nil {
		return a.Unmap().String()
	}
	return remote.String()
}

func (s *server) proxyGate(h http.Handler) http.Handler {
	if !s.cfg.BehindProxy {
		return h
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if a := remoteAddr(r); !s.trusted(a) {
			s.logRefused(a)
			apiErr(w, http.StatusForbidden, "direct_access_disabled", "direct access is disabled: open "+s.cfg.PublicURL, "url", s.cfg.PublicURL)
			return
		}
		h.ServeHTTP(w, r)
	})
}

var refused = struct {
	sync.Mutex
	seen map[netip.Addr]bool
}{seen: map[netip.Addr]bool{}}

// logRefused explains, once per address, why a connection was refused:
// usually the proxy's container got an address outside -trusted-proxies.
func (s *server) logRefused(a netip.Addr) {
	refused.Lock()
	defer refused.Unlock()
	if refused.seen[a] || len(refused.seen) > 1000 {
		return
	}
	refused.seen[a] = true
	log.Printf("refused a connection from %s: not a trusted proxy (%v). If this is your reverse proxy, add its address or network to -trusted-proxies.", a, s.cfg.TrustedProxies)
}

func (s *server) secureCookie() bool {
	if s.cfg.BehindProxy {
		return strings.HasPrefix(strings.ToLower(s.cfg.PublicURL), "https://")
	}
	return !s.cfg.NoTLS
}

// sameOrigin checks a WebSocket's Origin: the address the request came to,
// or the public address (a proxy may not pass the original Host on).
func (s *server) sameOrigin(r *http.Request) bool {
	o := r.Header.Get("Origin")
	if o == "" {
		return true // not a browser
	}
	u, err := url.Parse(o)
	if err != nil {
		return false
	}
	if strings.EqualFold(u.Host, r.Host) {
		return true
	}
	if s.cfg.PublicURL != "" {
		p, err := url.Parse(s.cfg.PublicURL)
		return err == nil && strings.EqualFold(u.Scheme, p.Scheme) && strings.EqualFold(u.Host, p.Host)
	}
	return false
}
