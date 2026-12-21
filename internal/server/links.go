package server

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"desktop-ultra/internal/audit"
	"desktop-ultra/internal/auth"
	"desktop-ultra/internal/sysuser"
)

// One-time sign-in links (desktop-ultra login), for accounts without a
// password. A token is 256 random bits, valid linkTTL, usable once.
const linkTTL = 60 * time.Second

type linkToken struct {
	user    *sysuser.Info
	expires time.Time
}

type linkStore struct {
	mu     sync.Mutex
	tokens map[string]linkToken
	issued map[string][]time.Time // per uid, to cap the issuing rate
}

func newLinkStore() *linkStore {
	return &linkStore{tokens: map[string]linkToken{}, issued: map[string][]time.Time{}}
}

var errTooManyLinks = errors.New("too many sign-in links requested, wait a minute")

func (l *linkStore) issue(u *sysuser.Info) (string, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	for k, t := range l.tokens {
		if now.After(t.expires) {
			delete(l.tokens, k)
		}
	}
	recent := l.issued[u.UID][:0]
	for _, t := range l.issued[u.UID] {
		if now.Sub(t) < time.Minute {
			recent = append(recent, t)
		}
	}
	if len(recent) >= 10 || len(l.tokens) >= 1000 {
		l.issued[u.UID] = recent
		return "", errTooManyLinks
	}
	l.issued[u.UID] = append(recent, now)

	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	tok := base64.RawURLEncoding.EncodeToString(b)
	l.tokens[tok] = linkToken{user: u, expires: now.Add(linkTTL)}
	return tok, nil
}

// get returns the token's user; take also consumes the token.
func (l *linkStore) get(tok string, take bool) *sysuser.Info {
	l.mu.Lock()
	defer l.mu.Unlock()
	t, ok := l.tokens[tok]
	if !ok {
		return nil
	}
	if take || time.Now().After(t.expires) {
		delete(l.tokens, tok)
	}
	if time.Now().After(t.expires) {
		return nil
	}
	return t.user
}

// linkURL guesses the address users open; -public-url overrides it.
func (s *server) linkURL(tok string) string {
	base := strings.TrimRight(s.cfg.PublicURL, "/")
	if base == "" {
		scheme := "https"
		if s.cfg.NoTLS {
			scheme = "http"
		}
		host, port, err := net.SplitHostPort(s.cfg.Listen)
		if err != nil {
			port = "8443"
		}
		if host == "" || host == "0.0.0.0" || host == "::" {
			host, _ = os.Hostname()
		}
		if strings.Contains(host, ":") {
			host = "[" + host + "]"
		}
		base = scheme + "://" + host
		if !(scheme == "https" && port == "443") && !(scheme == "http" && port == "80") {
			base += ":" + port
		}
	}
	// In the fragment: never sent to any server, so it stays out of logs.
	return base + "/#login=" + tok
}

// loginLink redeems (or, with peek, only describes) a sign-in link.
// The browser asks the user to confirm before redeeming, so a link sent
// by someone else cannot silently log the victim into another account.
func (s *server) loginLink(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get(csrfHeader) == "" {
		jsonErr(w, http.StatusForbidden, "missing CSRF header")
		return
	}
	var req struct {
		Token string
		Peek  bool
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		jsonErr(w, http.StatusBadRequest, "invalid request")
		return
	}
	ip := s.clientIP(r)
	if wait := s.limiter.blocked(ip, ":link"); wait > 0 {
		jsonErr(w, http.StatusTooManyRequests, "too many attempts, try again in "+wait.Round(time.Second).String())
		return
	}
	u := s.links.get(req.Token, !req.Peek)
	if u == nil {
		s.limiter.fail(ip, ":link")
		log.Printf("sign-in link refused from %s: unknown or expired token", ip)
		s.audit(audit.Entry{Kind: audit.SignInFailed, Method: "sign-in link", From: ip})
		jsonErr(w, http.StatusUnauthorized, "this sign-in link has expired or was already used")
		return
	}
	if req.Peek {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]string{"user": u.Name, "fullName": u.Gecos})
		return
	}
	// the account may have changed since the link was issued
	fresh, err := sysuser.Lookup(u.Name)
	if err != nil || fresh.UID != u.UID || !fresh.CanLogin() || (fresh.UID == "0" && !s.cfg.AllowRoot) {
		jsonErr(w, http.StatusUnauthorized, "this account cannot sign in")
		return
	}
	if err := auth.CheckAccount(s.cfg.PAMService, fresh.Name); err != nil {
		log.Printf("sign-in link refused for %s: %v", fresh.Name, err)
		jsonErr(w, http.StatusUnauthorized, "this account cannot sign in")
		return
	}
	s.limiter.success(ip, ":link")
	s.startSession(w, fresh, ip, "sign-in link")
}
