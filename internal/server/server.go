// Package server is the privileged front daemon: it authenticates users
// with PAM, starts one worker per session under the user's identity and
// proxies every session request to it.
package server

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"path"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"time"

	"desktop-ultra/internal/audit"
	"desktop-ultra/internal/auth"
	"desktop-ultra/internal/config"
	"desktop-ultra/internal/monitor"
	"desktop-ultra/internal/spawn"
	"desktop-ultra/internal/sysuser"
	"desktop-ultra/web"
)

// Config holds the daemon settings (see flags in cmd/desktop-ultra).
type Config struct {
	Listen     string
	DataDir    string
	RunDir     string
	TLSCert    string
	TLSKey     string
	NoTLS      bool
	PAMService string
	AllowRoot  bool
	// PasswordSignIn: PasswordSSH (as SSH allows it), PasswordAlways or
	// PasswordNever; passkeys and sign-in links are not affected
	PasswordSignIn string
	IdleTimeout    time.Duration
	Dev            bool
	Version        string
	// LinkSocket serves `desktop-ultra login` (sign-in links for accounts
	// without a password); PublicURL is the address put in those links.
	LinkSocket string
	PublicURL  string
	// BehindProxy: plain HTTP behind a TLS reverse proxy; only connections
	// from TrustedProxies are accepted, and their X-Forwarded-For is used.
	BehindProxy    bool
	TrustedProxies []netip.Prefix
	// ConfigPath is the settings file; Pending: it holds an unconfirmed
	// change; Locked: flags given on the command line (override the file).
	ConfigPath string
	Pending    bool
	Locked     []string
	AppCatalog string
}

const cookieName = "du_session"

// csrfHeader must accompany every state-changing request. Browsers can't
// add custom headers to cross-site requests without CORS, which we never
// grant.
const csrfHeader = "X-Desktop-Ultra"

var usernameRE = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,63}\$?$`)

type server struct {
	cfg      Config
	sessions *sessions
	limiter  *limiter
	static   http.Handler
	devUser  *sysuser.Info
	links    *linkStore
	passkeys *passkeyStore
	pending  pendingState
	frames   *appFrames
	build    string // the page's entry script, see buildInfo
	history  *monitor.History
	watcher  *monitor.Watcher
	drives   *monitor.DriveWatcher
	pools    *monitor.PoolWatcher
}

// Run starts the daemon and blocks until SIGINT/SIGTERM.
func Run(cfg Config) error {
	if cfg.BehindProxy {
		if cfg.PublicURL == "" {
			return errors.New("-behind-proxy needs -public-url (the address users open, e.g. https://desktop.example.com)")
		}
		if len(cfg.TrustedProxies) == 0 {
			return errors.New("-behind-proxy needs -trusted-proxies")
		}
		cfg.NoTLS = true
	}
	s := &server{cfg: cfg, sessions: newSessions(cfg.IdleTimeout), limiter: newLimiter(), links: newLinkStore(), passkeys: newPasskeyStore(cfg.DataDir), frames: newAppFrames()}

	if cfg.Dev {
		u, err := sysuser.Current()
		if err != nil {
			return err
		}
		s.devUser = u
		if strings.HasPrefix(cfg.Listen, ":") {
			cfg.Listen = "127.0.0.1" + cfg.Listen // never expose dev mode by default
		}
		log.Printf("!!! DEV MODE: no authentication, everything runs as %q. Never expose this. !!!", u.Name)
	} else {
		if !auth.Available || !spawn.Supported {
			return errors.New("this build has no PAM/worker support: build on Linux with CGO_ENABLED=1, or use -dev")
		}
		if os.Geteuid() != 0 {
			return errors.New("must run as root (to authenticate users and drop privileges); use -dev for development")
		}
		// the same rules as a sign-in, for sessions already open
		s.sessions.setCheck(func(u *sysuser.Info) error {
			fresh, err := sysuser.Lookup(u.Name)
			switch {
			case err != nil:
				return err
			case fresh.UID != u.UID:
				return errors.New("the name now belongs to another account")
			case !fresh.CanLogin():
				return errors.New("no login shell")
			case fresh.UID == "0" && !cfg.AllowRoot:
				return errors.New("root sign-in is disabled")
			}
			return auth.CheckAccount(cfg.PAMService, fresh.Name)
		})
	}

	dist, err := fs.Sub(web.Dist, "dist")
	if err != nil {
		return err
	}
	s.static = staticHandler(dist)
	s.build = entryScript(dist)

	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/login", s.login)
	mux.HandleFunc("POST /api/login/link", s.loginLink)
	mux.HandleFunc("POST /api/login/passkey/begin", s.passkeyLoginBegin)
	mux.HandleFunc("POST /api/login/passkey", s.passkeyLoginFinish)
	mux.HandleFunc("GET /api/passkeys", s.passkeyList)
	mux.HandleFunc("POST /api/passkeys/begin", s.passkeyRegisterBegin)
	mux.HandleFunc("POST /api/passkeys", s.passkeyRegisterFinish)
	mux.HandleFunc("PATCH /api/passkeys/{id}", s.passkeyEdit)
	mux.HandleFunc("DELETE /api/passkeys/{id}", s.passkeyEdit)
	mux.HandleFunc("GET /api/du/settings", s.settingsGet)
	mux.HandleFunc("POST /api/du/settings/{action}", s.settingsConfirm)
	mux.HandleFunc("POST /api/logout", s.logout)
	mux.HandleFunc("GET /api/session", s.sessionInfo)
	mux.HandleFunc("GET /api/hello", s.hello)
	mux.HandleFunc("GET /api/build", s.buildInfo)
	mux.HandleFunc("GET /api/du/history", s.historyGet)
	mux.HandleFunc("GET /api/du/alerts", s.alertsGet)
	mux.HandleFunc("GET /api/du/drives", s.drivesGet)
	mux.HandleFunc("/api/", s.proxy)
	mux.HandleFunc("POST /api/du/app-frame", s.appFrameURL)
	mux.HandleFunc("/a/", s.appFiles)
	mux.HandleFunc("/code/", s.codeProxy)
	mux.HandleFunc("/code", s.codeProxy)
	mux.Handle("/", s.static)

	handler := s.securityHeaders(s.proxyGate(mux))
	if cfg.Dev {
		handler = localHostOnly(handler)
	}
	srv := &http.Server{
		Addr:              cfg.Listen,
		Handler:           handler,
		ReadHeaderTimeout: 15 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}

	ln, err := listenTCP(cfg.Listen)
	if err != nil {
		return err
	}
	scheme := "https"
	if cfg.NoTLS {
		scheme = "http"
	} else {
		cert, err := loadOrCreateCert(cfg)
		if err != nil {
			return err
		}
		srv.TLSConfig = &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12}
		if cfg.TLSCert != "" {
			files := &certFiles{certFile: cfg.TLSCert, keyFile: cfg.TLSKey, cert: &cert}
			files.stamp = fileStamp(cfg.TLSCert) + fileStamp(cfg.TLSKey)
			srv.TLSConfig = &tls.Config{GetCertificate: files.get, MinVersion: tls.VersionTLS12}
		}
		ln = tls.NewListener(ln, srv.TLSConfig)
	}
	log.Printf("desktop-ultra %s listening on %s://%s", cfg.Version, scheme, displayAddr(cfg.Listen))
	if cfg.BehindProxy {
		log.Printf("behind a reverse proxy: public address %s, trusted proxies %v", cfg.PublicURL, cfg.TrustedProxies)
	}

	if !cfg.Dev {
		closeLinks, err := s.listenLinkSocket(cfg.LinkSocket)
		if err != nil {
			log.Printf("sign-in links disabled: %v", err)
		} else {
			defer closeLinks()
		}
	}

	if !cfg.Dev {
		spawn.PAMService = cfg.PAMService
		spawn.ExtraEnv = []string{"DU_CONFIG=" + cfg.ConfigPath, "DU_UNIT=" + config.Unit(), "DU_APP_CATALOG=" + cfg.AppCatalog, "DU_LISTEN=" + cfg.Listen, "DU_DATA=" + cfg.DataDir}
		if cfg.BehindProxy {
			spawn.ExtraEnv = append(spawn.ExtraEnv, "DU_BEHIND_PROXY=1")
		}
	}
	s.watchPending()

	watch, stopWatch := context.WithCancel(context.Background())
	s.history = monitor.NewHistory(cfg.DataDir)
	s.drives = monitor.NewDriveWatcher(cfg.DataDir)
	s.pools = monitor.NewPoolWatcher()
	s.watcher = monitor.NewWatcher(cfg.ConfigPath, cfg.DataDir, cfg.PublicURL, s.history, s.drives, s.pools)
	go s.history.Run(watch)
	go s.drives.Run(watch)
	go s.pools.Run(watch)
	go s.watcher.Run(watch)
	defer func() {
		stopWatch()
		s.history.Save()
	}()

	errc := make(chan error, 1)
	go func() { errc <- srv.Serve(ln) }()

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	select {
	case err := <-errc:
		s.sessions.closeAll()
		return err
	case <-sig:
		log.Print("shutting down")
	}
	s.sessions.closeAll()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	return srv.Shutdown(ctx)
}

func displayAddr(a string) string {
	if strings.HasPrefix(a, ":") {
		return "0.0.0.0" + a
	}
	return a
}

// longer than PAM's delay after a wrong password
const failTime = 3500 * time.Millisecond

func (s *server) login(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get(csrfHeader) == "" {
		apiErr(w, http.StatusForbidden, "csrf", "missing CSRF header")
		return
	}
	var req struct{ Username, Password string }
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&req); err != nil {
		apiErr(w, http.StatusBadRequest, "bad_request", "invalid request")
		return
	}
	ip := s.clientIP(r)
	start := time.Now()
	wait, done := s.limiter.begin(ip, req.Username)
	if wait > 0 {
		w.Header().Set("Retry-After", itoa(int(wait.Seconds())+1))
		tooMany(w, wait)
		return
	}
	defer done()

	fail := func(reason string) {
		log.Printf("login failed for %q from %s: %s", req.Username, ip, reason)
		e := audit.Entry{Kind: audit.SignInFailed, Method: "password", From: ip}
		if usernameRE.MatchString(req.Username) {
			e.User = req.Username
		}
		s.audit(e)
		s.limiter.fail(ip, req.Username)
		done()
		time.Sleep(time.Until(start.Add(failTime)))
		apiErr(w, http.StatusUnauthorized, "bad_credentials", "incorrect username or password")
	}

	var u *sysuser.Info
	var worker spawn.Worker
	if s.cfg.Dev {
		if req.Username != s.devUser.Name {
			fail("dev mode only accepts " + s.devUser.Name)
			return
		}
		u = s.devUser
		worker = spawn.InProcess(u)
	} else {
		if !usernameRE.MatchString(req.Username) || req.Password == "" {
			fail("malformed")
			return
		}
		// answered like a wrong password, or it would reveal the account
		if ok, why := s.passwordSignIn(r.Context(), req.Username, ip); !ok {
			fail("password sign-in refused: " + why)
			return
		}
		if err := auth.Authenticate(s.cfg.PAMService, req.Username, req.Password); err != nil {
			fail(err.Error())
			return
		}
		var err error
		u, err = sysuser.Lookup(req.Username)
		if err != nil {
			fail("lookup: " + err.Error())
			return
		}
		if u.UID == "0" && !s.cfg.AllowRoot {
			fail("root login disabled (use -allow-root)")
			return
		}
		if !u.CanLogin() {
			fail("account has no login shell")
			return
		}
	}
	s.limiter.success(ip, req.Username)
	if worker != nil {
		s.addSession(w, u, worker, ip, "password")
		return
	}
	s.startSession(w, u, ip, "password")
}

func (s *server) audit(e audit.Entry) {
	if err := audit.Record(s.cfg.DataDir, e); err != nil {
		log.Printf("audit: %v", err)
	}
}

func (s *server) startSession(w http.ResponseWriter, u *sysuser.Info, ip, how string) {
	if worker := s.sessions.takeParked(u); worker != nil {
		s.addSession(w, u, worker, ip, how)
		return
	}
	worker, err := spawn.Start(u, s.cfg.RunDir, ip)
	if err != nil {
		log.Printf("cannot start worker for %s: %v", u.Name, err)
		apiErr(w, http.StatusInternalServerError, "session_start_failed", "could not start your session")
		return
	}
	s.addSession(w, u, worker, ip, how)
}

func (s *server) addSession(w http.ResponseWriter, u *sysuser.Info, worker spawn.Worker, ip, how string) {
	sess := s.sessions.add(u, worker)
	log.Printf("login: %s from %s (%s)", u.Name, ip, how)
	s.audit(audit.Entry{Kind: audit.SignIn, User: u.Name, Method: how, From: ip})
	http.SetCookie(w, &http.Cookie{
		Name:     cookieName,
		Value:    sess.id,
		Path:     "/",
		HttpOnly: true,
		Secure:   s.secureCookie(),
		SameSite: http.SameSiteStrictMode,
	})
	s.writeSession(w, sess)
}

func (s *server) logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(cookieName); err == nil {
		if sess := s.sessions.get(c.Value); sess != nil {
			log.Printf("logout: %s", sess.user.Name)
		}
		s.sessions.remove(c.Value)
	}
	http.SetCookie(w, &http.Cookie{Name: cookieName, Value: "", Path: "/", MaxAge: -1, HttpOnly: true, Secure: s.secureCookie(), SameSite: http.SameSiteStrictMode})
	w.WriteHeader(http.StatusNoContent)
}

// hello is public, so it says nothing about the server (no name, no version)
// beyond what the sign-in page shows: whether passwords and links can be used.
func (s *server) hello(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(map[string]any{
		"dev":       s.cfg.Dev,
		"passwords": s.cfg.Dev || s.cfg.PasswordSignIn != PasswordNever,
		"links":     s.cfg.LinkSocket != "",
	})
}

// buildInfo needs no session: the sign-in page asks it too, and the entry
// script it names is in the page anyone can load.
func (s *server) buildInfo(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(map[string]string{"build": s.build})
}

var entryRe = regexp.MustCompile(`<script type="module"[^>]* src="(/assets/[^"]+\.js)"`)

func entryScript(dist fs.FS) string {
	b, err := fs.ReadFile(dist, "index.html")
	if err != nil {
		return ""
	}
	if m := entryRe.FindSubmatch(b); m != nil {
		return string(m[1])
	}
	return ""
}

func (s *server) sessionInfo(w http.ResponseWriter, r *http.Request) {
	sess := s.current(r)
	if sess == nil {
		apiErr(w, http.StatusUnauthorized, "not_signed_in", "not logged in")
		return
	}
	sess.touch()
	s.writeSession(w, sess)
}

func (s *server) writeSession(w http.ResponseWriter, sess *session) {
	host, _ := os.Hostname()
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(map[string]any{
		"user":     sess.user,
		"hostname": host,
		"os":       runtime.GOOS,
		"version":  s.cfg.Version,
		"dev":      s.cfg.Dev,
	})
}

func (s *server) current(r *http.Request) *session {
	c, err := r.Cookie(cookieName)
	if err != nil {
		return nil
	}
	return s.sessions.get(c.Value)
}

func (s *server) proxy(w http.ResponseWriter, r *http.Request) {
	sess := s.current(r)
	if sess == nil {
		apiErr(w, http.StatusUnauthorized, "not_signed_in", "not logged in")
		return
	}
	if isWebSocket(r) {
		if !s.sameOrigin(r) {
			apiErr(w, http.StatusForbidden, "bad_origin", "bad origin")
			return
		}
	} else if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Header.Get(csrfHeader) == "" {
		apiErr(w, http.StatusForbidden, "csrf", "missing CSRF header")
		return
	}
	sess.touch()
	sess.serve(w, r)
}

// codeProxy forwards /code/… (code-server, see worker/code.go) to the
// session's worker. Unlike /api/ it needs no CSRF header (code-server's
// own requests don't carry it): the SameSite=Strict cookie keeps other
// sites out, and WebSockets must come from this origin.
func (s *server) codeProxy(w http.ResponseWriter, r *http.Request) {
	sess := s.current(r)
	if sess == nil {
		http.Error(w, "Not signed in: open Code from the desktop.", http.StatusUnauthorized)
		return
	}
	if isWebSocket(r) && !s.sameOrigin(r) {
		http.Error(w, "bad origin", http.StatusForbidden)
		return
	}
	sess.touch()
	sess.serve(w, r)
}

func isWebSocket(r *http.Request) bool {
	return strings.EqualFold(r.Header.Get("Upgrade"), "websocket")
}

func staticHandler(dist fs.FS) http.Handler {
	files := http.FileServerFS(dist)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if p == "" {
			p = "index.html"
		}
		if _, err := fs.Stat(dist, p); err != nil {
			if _, err := fs.Stat(dist, "index.html"); err != nil {
				http.Error(w, "UI not built: run `make web` (or `npm run build` in web/)", http.StatusNotFound)
				return
			}
			r = r.Clone(r.Context())
			r.URL.Path = "/"
		}
		if strings.HasPrefix(p, "assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		files.ServeHTTP(w, r)
	})
}

func (s *server) securityHeaders(h http.Handler) http.Handler {
	// HSTS only with a trusted certificate: with the self-signed one, the
	// browser would refuse the site with no way to click through.
	publicHost := ""
	if u, err := url.Parse(s.cfg.PublicURL); err == nil {
		publicHost = u.Host
	}
	hsts := (!s.cfg.NoTLS && s.cfg.TLSCert != "") ||
		(s.cfg.BehindProxy && strings.HasPrefix(strings.ToLower(s.cfg.PublicURL), "https://"))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hd := w.Header()
		if hsts {
			hd.Set("Strict-Transport-Security", "max-age=31536000")
		}
		hd.Set("X-Content-Type-Options", "nosniff")
		hd.Set("Referrer-Policy", "no-referrer")
		if strings.HasPrefix(r.URL.Path, "/a/") {
			// app frames: the worker sets a sandbox CSP
			hd.Set("X-Frame-Options", "SAMEORIGIN")
			h.ServeHTTP(w, r)
			return
		}
		if isPortProxy(r.URL.Path) {
			// code-server's port proxy: whatever listens on a local port,
			// maybe another user's program. Sandboxed into an opaque origin,
			// it can't use the session or the API.
			hd.Set("Content-Security-Policy", "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads")
			hd.Set("X-Frame-Options", "SAMEORIGIN")
			h.ServeHTTP(w, r)
			return
		}
		if r.URL.Path == "/code" || strings.HasPrefix(r.URL.Path, "/code/") {
			// code-server (Code app): framed by the desktop, sets its own CSP
			hd.Set("X-Frame-Options", "SAMEORIGIN")
			if isCodeResource(r.URL.Path) {
				// any file the account can read, served with its own type: an
				// HTML file there must not run on the desktop's origin
				hd.Set("Content-Security-Policy", "sandbox")
			}
			h.ServeHTTP(w, r)
			return
		}
		if r.URL.Path == "/api/fs/raw" {
			// files shown by Preview: the worker sets their (stricter) CSP;
			// PDFs are framed by the page itself
			hd.Set("X-Frame-Options", "SAMEORIGIN")
			h.ServeHTTP(w, r)
			return
		}
		hd.Set("X-Frame-Options", "DENY")
		hd.Set("Content-Security-Policy",
			"default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "+
				"connect-src 'self'"+wsSources(r.Host, publicHost)+"; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		h.ServeHTTP(w, r)
	})
}

// isPortProxy: code-server's /proxy/<port>/ and /absproxy/<port>/ routes.
// Cleaned and lowercased first (code-server's router ignores case), so
// "/code/x/../PROXY/" doesn't slip past.
func isPortProxy(p string) bool {
	p = strings.ToLower(path.Clean(p))
	return strings.HasPrefix(p, "/code/proxy/") || p == "/code/proxy" ||
		strings.HasPrefix(p, "/code/absproxy/") || p == "/code/absproxy"
}

func isCodeResource(p string) bool {
	p = strings.ToLower(path.Clean(p))
	return strings.HasSuffix(p, "/vscode-remote-resource") || strings.Contains(p, "/vscode-remote-resource/")
}

func jsonErr(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

// apiErr sends msg in English with a code the interface translates
// ("errors.<code>" in web/src/locales), args filling its {placeholders}.
// args are key, value pairs.
func apiErr(w http.ResponseWriter, status int, code, msg string, args ...any) {
	body := map[string]any{"error": msg, "code": code}
	if len(args) > 0 {
		m := map[string]any{}
		for i := 0; i+1 < len(args); i += 2 {
			m[fmt.Sprint(args[i])] = args[i+1]
		}
		body["args"] = m
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(body)
}

func tooMany(w http.ResponseWriter, wait time.Duration) {
	secs := int(wait.Round(time.Second).Seconds())
	apiErr(w, http.StatusTooManyRequests, "too_many_attempts", "too many attempts, try again in "+wait.Round(time.Second).String(), "seconds", secs)
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}

var hostRE = regexp.MustCompile(`^[A-Za-z0-9.\-]+(:[0-9]+)?$|^\[[0-9A-Fa-f:.]+\](:[0-9]+)?$`)

// wsSources: the terminal's WebSockets, to this server only. Spelled out
// because older browsers don't count ws: and wss: as 'self'.
func wsSources(hosts ...string) string {
	var out string
	for i, host := range hosts {
		if hostRE.MatchString(host) && !slices.Contains(hosts[:i], host) {
			out += " wss://" + host + " ws://" + host
		}
	}
	return out
}

// localHostOnly guards dev mode, which asks for no password: a web page can
// point its own domain at 127.0.0.1 (DNS rebinding) and reach a daemon
// listening there, but its requests still carry its own name in Host.
func localHostOnly(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if hp, _, err := net.SplitHostPort(host); err == nil {
			host = hp
		}
		host = strings.ToLower(strings.Trim(host, "[]"))
		if host != "localhost" && host != "127.0.0.1" && host != "::1" && !strings.HasSuffix(host, ".localhost") {
			http.Error(w, "dev mode only answers to localhost", http.StatusForbidden)
			return
		}
		h.ServeHTTP(w, r)
	})
}
