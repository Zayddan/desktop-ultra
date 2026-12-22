package server

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"

	"desktop-ultra/internal/audit"
	"desktop-ultra/internal/auth"
	"desktop-ultra/internal/spawn"
	"desktop-ultra/internal/sysuser"
)

// Passkeys (WebAuthn). The daemon keeps only public keys, in
// <data-dir>/passkeys.json (root, 0600); the private keys stay in the
// user's password manager, device or security key. A passkey is added from
// an open session and signs in without a user name (discoverable
// credentials) with user verification (PIN, biometrics) required.
//
// A passkey is bound to the domain it was created on (the RP ID): it only
// works when Desktop Ultra is opened at that same domain, over HTTPS with
// a certificate the browser trusts (or on localhost).

const (
	ceremonyTTL     = 3 * time.Minute
	maxPasskeys     = 20
	maxCeremonies   = 1000
	passkeyNameMax  = 64
	passkeyBodyMax  = 64 << 10
	passkeyRPName   = "Desktop Ultra"
	passkeyFileName = "passkeys.json"
)

type passkey struct {
	ID       string              `json:"id"` // base64url credential ID
	Name     string              `json:"name"`
	RPID     string              `json:"rpId"`
	Created  time.Time           `json:"created"`
	LastUsed time.Time           `json:"lastUsed,omitzero"`
	Cred     webauthn.Credential `json:"credential"`
}

type pkUser struct {
	Name   string     `json:"name"`
	Handle []byte     `json:"handle"` // WebAuthn user.id: random, not the uid
	Keys   []*passkey `json:"keys"`
}

type ceremony struct {
	register bool
	uid      string  // registration: the session's user
	user     *pkUser // registration: snapshot (with a new handle for a first passkey)
	origin   string
	rpID     string
	data     webauthn.SessionData
	expires  time.Time
}

type passkeyStore struct {
	mu         sync.Mutex
	path       string
	broken     error              // unreadable file: never overwrite it
	users      map[string]*pkUser // by uid
	ceremonies map[string]*ceremony
}

func newPasskeyStore(dataDir string) *passkeyStore {
	p := &passkeyStore{path: filepath.Join(dataDir, passkeyFileName), users: map[string]*pkUser{}, ceremonies: map[string]*ceremony{}}
	b, err := os.ReadFile(p.path)
	switch {
	case errors.Is(err, os.ErrNotExist):
	case err != nil:
		p.broken = err
	default:
		var f struct{ Users map[string]*pkUser }
		if err := json.Unmarshal(b, &f); err != nil {
			p.broken = fmt.Errorf("%s: %w", p.path, err)
		} else if f.Users != nil {
			p.users = f.Users
		}
	}
	if p.broken != nil {
		log.Printf("passkeys disabled: %v", p.broken)
	}
	return p
}

// save writes the store atomically. Caller holds mu.
func (p *passkeyStore) save() error {
	b, err := json.MarshalIndent(map[string]any{"users": p.users}, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(p.path), 0o700); err != nil {
		return err
	}
	tmp := p.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, p.path)
}

func (p *passkeyStore) addCeremony(c *ceremony) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	now := time.Now()
	for k, x := range p.ceremonies {
		if now.After(x.expires) {
			delete(p.ceremonies, k)
		}
	}
	if len(p.ceremonies) >= maxCeremonies {
		return "", errors.New("too many passkey requests, try again in a minute")
	}
	id := randomID(18)
	c.expires = now.Add(ceremonyTTL)
	p.ceremonies[id] = c
	return id, nil
}

func (p *passkeyStore) takeCeremony(id string) *ceremony {
	p.mu.Lock()
	defer p.mu.Unlock()
	c := p.ceremonies[id]
	delete(p.ceremonies, id)
	if c == nil || time.Now().After(c.expires) {
		return nil
	}
	return c
}

// waUser presents one account to the library, with only the passkeys of
// the domain in use.
type waUser struct {
	uid  string
	u    pkUser
	rpID string
}

func (w *waUser) WebAuthnID() []byte          { return w.u.Handle }
func (w *waUser) WebAuthnName() string        { return w.u.Name }
func (w *waUser) WebAuthnDisplayName() string { return w.u.Name }
func (w *waUser) WebAuthnCredentials() []webauthn.Credential {
	var out []webauthn.Credential
	for _, k := range w.u.Keys {
		if k.RPID == w.rpID {
			out = append(out, k.Cred)
		}
	}
	return out
}

// snapshot copies a user record (caller holds mu).
func snapshot(uid string, u *pkUser, rpID string) *waUser {
	c := *u
	c.Handle = append([]byte(nil), u.Handle...)
	c.Keys = make([]*passkey, len(u.Keys))
	for i, k := range u.Keys {
		k := *k
		c.Keys[i] = &k
	}
	return &waUser{uid: uid, u: c, rpID: rpID}
}

// passkeyOrigin returns the origin and RP ID this request's passkeys are
// bound to. The browser enforces that the page's origin really is this
// one; we only have to refuse addresses where passkeys cannot work.
func (s *server) passkeyOrigin(r *http.Request) (origin, rpID string, err error) {
	o, perr := url.Parse(r.Header.Get("Origin"))
	if perr != nil || o.Host == "" || (o.Scheme != "https" && o.Scheme != "http") {
		return "", "", errors.New("missing or invalid Origin header")
	}
	if s.cfg.PublicURL != "" {
		pub, err := url.Parse(s.cfg.PublicURL)
		if err == nil && !strings.EqualFold(pub.Scheme+"://"+pub.Host, o.Scheme+"://"+o.Host) {
			return "", "", fmt.Errorf("passkeys work at %s://%s: open Desktop Ultra there", pub.Scheme, pub.Host)
		}
	} else if !strings.EqualFold(o.Host, r.Host) {
		return "", "", errors.New("bad origin")
	}
	host := strings.ToLower(o.Hostname())
	if net.ParseIP(host) != nil {
		return "", "", errors.New("passkeys need a domain name: they don't work when the server is opened by its IP address")
	}
	if o.Scheme != "https" && host != "localhost" && !strings.HasSuffix(host, ".localhost") {
		return "", "", errors.New("passkeys need HTTPS")
	}
	return o.Scheme + "://" + o.Host, host, nil
}

func newWebAuthn(origin, rpID string) (*webauthn.WebAuthn, error) {
	return webauthn.New(&webauthn.Config{
		RPID:          rpID,
		RPDisplayName: passkeyRPName,
		RPOrigins:     []string{origin},
		AuthenticatorSelection: protocol.AuthenticatorSelection{
			ResidentKey:        protocol.ResidentKeyRequirementRequired,
			RequireResidentKey: protocol.ResidentKeyRequired(),
			UserVerification:   protocol.VerificationRequired,
		},
		AttestationPreference: protocol.PreferNoAttestation,
	})
}

func (s *server) passkeyReady(w http.ResponseWriter, r *http.Request) (*webauthn.WebAuthn, string, string, bool) {
	if r.Header.Get(csrfHeader) == "" {
		apiErr(w, http.StatusForbidden, "csrf", "missing CSRF header")
		return nil, "", "", false
	}
	if s.passkeys.broken != nil {
		apiErr(w, http.StatusServiceUnavailable, "passkeys_unavailable", "passkeys are unavailable on this server (see the daemon log)")
		return nil, "", "", false
	}
	origin, rpID, err := s.passkeyOrigin(r)
	if err != nil {
		jsonErr(w, http.StatusBadRequest, err.Error())
		return nil, "", "", false
	}
	wa, err := newWebAuthn(origin, rpID)
	if err != nil {
		apiErr(w, http.StatusBadRequest, "passkey_bad_address", "passkeys are not available at this address: "+err.Error(), "detail", err.Error())
		return nil, "", "", false
	}
	return wa, origin, rpID, true
}

func (s *server) passkeyLoginBegin(w http.ResponseWriter, r *http.Request) {
	wa, origin, rpID, ok := s.passkeyReady(w, r)
	if !ok {
		return
	}
	if wait := s.limiter.blocked(s.clientIP(r), ":passkey"); wait > 0 {
		tooMany(w, wait)
		return
	}
	assertion, data, err := wa.BeginDiscoverableLogin(webauthn.WithUserVerification(protocol.VerificationRequired))
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	id, err := s.passkeys.addCeremony(&ceremony{origin: origin, rpID: rpID, data: *data})
	if err != nil {
		jsonErr(w, http.StatusTooManyRequests, err.Error())
		return
	}
	writeJSON(w, map[string]any{"id": id, "options": assertion})
}

func (s *server) passkeyLoginFinish(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get(csrfHeader) == "" {
		apiErr(w, http.StatusForbidden, "csrf", "missing CSRF header")
		return
	}
	var req struct {
		ID         string
		Credential json.RawMessage
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, passkeyBodyMax)).Decode(&req); err != nil {
		apiErr(w, http.StatusBadRequest, "bad_request", "invalid request")
		return
	}
	ip := s.clientIP(r)
	if wait := s.limiter.blocked(ip, ":passkey"); wait > 0 {
		tooMany(w, wait)
		return
	}
	fail := func(reason, code, msg string) {
		log.Printf("passkey sign-in refused from %s: %s", ip, reason)
		s.audit(audit.Entry{Kind: audit.SignInFailed, Method: "passkey", From: ip})
		s.limiter.fail(ip, ":passkey")
		apiErr(w, http.StatusUnauthorized, code, msg)
	}
	c := s.passkeys.takeCeremony(req.ID)
	if c == nil || c.register {
		fail("unknown or expired request", "passkey_expired", "the passkey request expired, try again")
		return
	}
	wa, err := newWebAuthn(c.origin, c.rpID)
	if err != nil {
		fail(err.Error(), "passkey_bad_address", "passkeys are not available at this address")
		return
	}
	parsed, err := protocol.ParseCredentialRequestResponseBytes(req.Credential)
	if err != nil {
		fail("parse: "+err.Error(), "passkey_invalid", "the passkey response was invalid")
		return
	}

	unknown := false
	var found *waUser
	handler := func(rawID, userHandle []byte) (webauthn.User, error) {
		s.passkeys.mu.Lock()
		defer s.passkeys.mu.Unlock()
		for uid, u := range s.passkeys.users {
			if !bytes.Equal(u.Handle, userHandle) {
				continue
			}
			found = snapshot(uid, u, c.rpID)
			for _, k := range found.WebAuthnCredentials() {
				if bytes.Equal(k.ID, rawID) {
					return found, nil
				}
			}
			unknown = true // removed from Desktop Ultra, still in the password manager
			return nil, errors.New("unknown credential")
		}
		unknown = true
		return nil, errors.New("unknown user handle")
	}
	_, cred, err := wa.ValidatePasskeyLogin(handler, c.data, parsed)
	if err != nil || found == nil {
		if unknown {
			fail("unknown passkey", "passkey_unknown", "this passkey is not registered on this server (it may have been removed)")
		} else {
			fail(fmt.Sprint(err), "passkey_refused", "this passkey was not accepted")
		}
		return
	}
	if cred.Authenticator.CloneWarning {
		fail("signature counter went backwards for "+found.u.Name+": possible cloned authenticator", "passkey_cloned", "this passkey was refused (possible copy of the authenticator); sign in another way and remove it")
		return
	}

	id := base64.RawURLEncoding.EncodeToString(cred.ID)
	var label string
	s.passkeys.mu.Lock()
	if u := s.passkeys.users[found.uid]; u != nil {
		for _, k := range u.Keys {
			if k.ID == id {
				k.Cred, k.LastUsed, label = *cred, time.Now().UTC(), k.Name
			}
		}
		if err := s.passkeys.save(); err != nil {
			log.Printf("passkeys: save: %v", err)
		}
	}
	s.passkeys.mu.Unlock()

	// the account must still exist and be allowed in, as with a password
	var fresh *sysuser.Info
	if s.cfg.Dev {
		if found.u.Name != s.devUser.Name {
			fail("dev mode only accepts "+s.devUser.Name, "account_cannot_sign_in", "this account cannot sign in")
			return
		}
		fresh = s.devUser
	} else {
		fresh, err = sysuser.Lookup(found.u.Name)
		if err != nil || fresh.UID != found.uid || !fresh.CanLogin() || (fresh.UID == "0" && !s.cfg.AllowRoot) {
			fail("account "+found.u.Name+" can no longer sign in", "account_cannot_sign_in", "this account cannot sign in")
			return
		}
		if err := auth.CheckAccount(s.cfg.PAMService, fresh.Name); err != nil {
			fail("account "+fresh.Name+": "+err.Error(), "account_cannot_sign_in", "this account cannot sign in")
			return
		}
	}
	s.limiter.success(ip, ":passkey")
	how := "passkey " + strconvQuote(label)
	if s.cfg.Dev {
		s.addSession(w, fresh, spawn.InProcess(fresh), ip, how)
		return
	}
	s.startSession(w, fresh, ip, how)
}

type passkeyInfo struct {
	ID       string    `json:"id"`
	Name     string    `json:"name"`
	RPID     string    `json:"rpId"`
	Created  time.Time `json:"created"`
	LastUsed time.Time `json:"lastUsed,omitzero"`
	Synced   bool      `json:"synced"`
}

func info(k *passkey) passkeyInfo {
	return passkeyInfo{ID: k.ID, Name: k.Name, RPID: k.RPID, Created: k.Created, LastUsed: k.LastUsed, Synced: k.Cred.Flags.BackupEligible}
}

func (s *server) passkeyList(w http.ResponseWriter, r *http.Request) {
	sess := s.current(r)
	if sess == nil {
		apiErr(w, http.StatusUnauthorized, "not_signed_in", "not logged in")
		return
	}
	out := []passkeyInfo{}
	s.passkeys.mu.Lock()
	if u := s.passkeys.users[sess.user.UID]; u != nil {
		for _, k := range u.Keys {
			out = append(out, info(k))
		}
	}
	s.passkeys.mu.Unlock()
	writeJSON(w, map[string]any{"passkeys": out, "available": s.passkeys.broken == nil})
}

func (s *server) passkeyRegisterBegin(w http.ResponseWriter, r *http.Request) {
	sess := s.current(r)
	if sess == nil {
		apiErr(w, http.StatusUnauthorized, "not_signed_in", "not logged in")
		return
	}
	wa, origin, rpID, ok := s.passkeyReady(w, r)
	if !ok {
		return
	}
	uid := sess.user.UID
	s.passkeys.mu.Lock()
	u := s.passkeys.users[uid]
	if u == nil {
		u = &pkUser{Name: sess.user.Name, Handle: randomBytes(32)}
	}
	user := snapshot(uid, u, rpID)
	user.u.Name = sess.user.Name
	s.passkeys.mu.Unlock()
	if len(user.u.Keys) >= maxPasskeys {
		apiErr(w, http.StatusBadRequest, "passkey_limit", fmt.Sprintf("you already have %d passkeys: remove one first", maxPasskeys), "max", maxPasskeys)
		return
	}
	creation, data, err := wa.BeginRegistration(user,
		webauthn.WithExclusions(webauthn.Credentials(user.WebAuthnCredentials()).CredentialDescriptors()))
	if err != nil {
		jsonErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	id, err := s.passkeys.addCeremony(&ceremony{register: true, uid: uid, user: &user.u, origin: origin, rpID: rpID, data: *data})
	if err != nil {
		jsonErr(w, http.StatusTooManyRequests, err.Error())
		return
	}
	writeJSON(w, map[string]any{"id": id, "options": creation})
}

func (s *server) passkeyRegisterFinish(w http.ResponseWriter, r *http.Request) {
	sess := s.current(r)
	if sess == nil {
		apiErr(w, http.StatusUnauthorized, "not_signed_in", "not logged in")
		return
	}
	if r.Header.Get(csrfHeader) == "" {
		apiErr(w, http.StatusForbidden, "csrf", "missing CSRF header")
		return
	}
	var req struct {
		ID         string
		Name       string
		Credential json.RawMessage
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, passkeyBodyMax)).Decode(&req); err != nil {
		apiErr(w, http.StatusBadRequest, "bad_request", "invalid request")
		return
	}
	c := s.passkeys.takeCeremony(req.ID)
	if c == nil || !c.register || c.uid != sess.user.UID {
		apiErr(w, http.StatusBadRequest, "passkey_expired", "the passkey request expired, try again")
		return
	}
	wa, err := newWebAuthn(c.origin, c.rpID)
	if err != nil {
		jsonErr(w, http.StatusBadRequest, err.Error())
		return
	}
	parsed, err := protocol.ParseCredentialCreationResponseBytes(req.Credential)
	if err != nil {
		apiErr(w, http.StatusBadRequest, "passkey_invalid", "the passkey response was invalid")
		return
	}
	user := &waUser{uid: c.uid, u: *c.user, rpID: c.rpID}
	cred, err := wa.CreateCredential(user, c.data, parsed)
	if err != nil {
		log.Printf("passkey registration failed for %s: %v", sess.user.Name, err)
		apiErr(w, http.StatusBadRequest, "passkey_not_added", "the passkey could not be added")
		return
	}
	k := &passkey{
		ID:      base64.RawURLEncoding.EncodeToString(cred.ID),
		Name:    cleanName(req.Name),
		RPID:    c.rpID,
		Created: time.Now().UTC(),
		Cred:    *cred,
	}

	s.passkeys.mu.Lock()
	defer s.passkeys.mu.Unlock()
	u := s.passkeys.users[c.uid]
	if u == nil {
		u = &pkUser{Name: sess.user.Name, Handle: c.user.Handle}
		s.passkeys.users[c.uid] = u
	} else if !bytes.Equal(u.Handle, c.user.Handle) {
		apiErr(w, http.StatusConflict, "passkeys_changed", "your passkeys changed meanwhile, try again")
		return
	}
	u.Name = sess.user.Name
	for _, x := range s.passkeys.users {
		for _, y := range x.Keys {
			if y.ID == k.ID {
				apiErr(w, http.StatusConflict, "passkey_exists", "this passkey is already registered")
				return
			}
		}
	}
	if len(u.Keys) >= maxPasskeys {
		apiErr(w, http.StatusBadRequest, "passkey_limit", fmt.Sprintf("you already have %d passkeys: remove one first", maxPasskeys), "max", maxPasskeys)
		return
	}
	u.Keys = append(u.Keys, k)
	if err := s.passkeys.save(); err != nil {
		u.Keys = u.Keys[:len(u.Keys)-1]
		log.Printf("passkeys: save: %v", err)
		apiErr(w, http.StatusInternalServerError, "passkey_save_failed", "could not save the passkey")
		return
	}
	log.Printf("passkey %q added for %s (%s)", k.Name, sess.user.Name, k.RPID)
	s.audit(audit.Entry{Kind: audit.Action, User: sess.user.Name, Action: fmt.Sprintf("Added passkey %q", k.Name), Code: "passkey_added", Args: map[string]any{"name": k.Name}, From: s.clientIP(r)})
	writeJSON(w, info(k))
}

// passkeyEdit renames (PATCH, {name}) or removes (DELETE) one of the
// session user's passkeys.
func (s *server) passkeyEdit(w http.ResponseWriter, r *http.Request) {
	sess := s.current(r)
	if sess == nil {
		apiErr(w, http.StatusUnauthorized, "not_signed_in", "not logged in")
		return
	}
	if r.Header.Get(csrfHeader) == "" {
		apiErr(w, http.StatusForbidden, "csrf", "missing CSRF header")
		return
	}
	var name string
	if r.Method == http.MethodPatch {
		var req struct{ Name string }
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
			apiErr(w, http.StatusBadRequest, "bad_request", "invalid request")
			return
		}
		name = cleanName(req.Name)
	}
	id := r.PathValue("id")

	s.passkeys.mu.Lock()
	defer s.passkeys.mu.Unlock()
	u := s.passkeys.users[sess.user.UID]
	idx := -1
	if u != nil {
		for i, k := range u.Keys {
			if k.ID == id {
				idx = i
			}
		}
	}
	if idx < 0 {
		apiErr(w, http.StatusNotFound, "passkey_not_found", "no such passkey")
		return
	}
	k := u.Keys[idx]
	before := *k
	if r.Method == http.MethodDelete {
		u.Keys = append(u.Keys[:idx:idx], u.Keys[idx+1:]...)
	} else {
		k.Name = name
	}
	if err := s.passkeys.save(); err != nil {
		if r.Method == http.MethodDelete {
			u.Keys = append(u.Keys[:idx:idx], append([]*passkey{k}, u.Keys[idx:]...)...)
		} else {
			*k = before
		}
		log.Printf("passkeys: save: %v", err)
		apiErr(w, http.StatusInternalServerError, "save_failed", "could not save the change")
		return
	}
	if r.Method == http.MethodDelete {
		log.Printf("passkey %q removed by %s", k.Name, sess.user.Name)
		s.audit(audit.Entry{Kind: audit.Action, User: sess.user.Name, Action: fmt.Sprintf("Removed passkey %q", k.Name), Code: "passkey_removed", Args: map[string]any{"name": k.Name}, From: s.clientIP(r)})
		w.WriteHeader(http.StatusNoContent)
		return
	}
	writeJSON(w, info(k))
}

func cleanName(s string) string {
	s = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return -1
		}
		return r
	}, strings.TrimSpace(s))
	if r := []rune(s); len(r) > passkeyNameMax {
		s = string(r[:passkeyNameMax])
	}
	if s == "" {
		s = "Passkey"
	}
	return s
}

func randomBytes(n int) []byte {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return b
}

func randomID(n int) string { return base64.RawURLEncoding.EncodeToString(randomBytes(n)) }

func strconvQuote(s string) string { b, _ := json.Marshal(s); return string(b) }

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}
