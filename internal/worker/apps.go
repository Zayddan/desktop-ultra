package worker

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"

	"desktop-ultra/internal/apps"
	"desktop-ultra/internal/sandbox"
)

// Apps, worker side: listing, serving their files to the sandboxed
// frame (through the daemon's /a/<token>/ capability URLs), installing,
// and running their backends as the user.

type appState struct {
	mu       sync.Mutex
	stageDir string               // private folder for downloads being reviewed
	stages   map[string]stagedApp // by stage id
	backends map[string]*appBackend
	starting map[string]*sync.Mutex // by app id: one start at a time
	closed   int                    // times everything was stopped

	catMu    sync.Mutex
	catalog  []byte
	catAt    time.Time
	catIcons map[string]catIcon // by address

	revMu   sync.RWMutex
	revoked []apps.Revocation
}

type catIcon struct {
	data  []byte
	ctype string
	at    time.Time
}

type stagedApp struct {
	root     string
	manifest *apps.Manifest
}

func newAppState() *appState {
	return &appState{stages: map[string]stagedApp{}, backends: map[string]*appBackend{}, starting: map[string]*sync.Mutex{}, catIcons: map[string]catIcon{}}
}

func (p *appState) close() {
	p.mu.Lock()
	bs := p.backends
	p.backends = map[string]*appBackend{}
	p.closed++
	dir := p.stageDir
	p.stageDir = ""
	p.mu.Unlock()
	for _, b := range bs {
		b.stop()
	}
	if dir != "" {
		os.RemoveAll(dir)
	}
}

func (p *appState) stopBackend(id string) {
	defer p.lockStart(id)()
	p.mu.Lock()
	b := p.backends[id]
	delete(p.backends, id)
	p.mu.Unlock()
	if b != nil {
		b.stop()
	}
}

func (p *appState) lockStart(id string) (unlock func()) {
	p.mu.Lock()
	m := p.starting[id]
	if m == nil {
		m = &sync.Mutex{}
		p.starting[id] = m
	}
	p.mu.Unlock()
	m.Lock()
	return m.Unlock
}

type appInfo struct {
	apps.Installed
	PermissionText map[string]string `json:"permissionText"`
	Revoked        *apps.Revocation  `json:"revoked,omitempty"`
	FullAccount    bool              `json:"fullAccount,omitempty"`
}

func describeApp(p apps.Installed) appInfo {
	t := map[string]string{}
	for _, k := range p.Permissions {
		t[k] = apps.Permissions[k]
	}
	return appInfo{Installed: p, PermissionText: t, FullAccount: p.Manifest.FullAccount()}
}

func (h *handler) appList(w http.ResponseWriter, r *http.Request) {
	list, broken := apps.List(h.env.Home)
	out := make([]appInfo, 0, len(list))
	for _, p := range list {
		a := describeApp(p)
		a.Revoked = h.apps.revocation(p.Manifest)
		out = append(out, a)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"apps":       out,
		"broken":     broken,
		"catalog":    os.Getenv("DU_APP_CATALOG") != "",
		"systemDir":  apps.SystemDir,
		"userDir":    apps.UserDir(h.env.Home),
		"permission": apps.Permissions,
	})
}

func (h *handler) appIcon(w http.ResponseWriter, r *http.Request) {
	p, ok := apps.Find(h.env.Home, r.PathValue("id"))
	if !ok || p.Icon == "" {
		http.NotFound(w, r)
		return
	}
	serveSandboxed(w, r, p.Dir, p.Icon, "default-src 'none'; style-src 'unsafe-inline'; sandbox")
}

// serveSandboxed serves name from dir (no escape through links), with a
// sandbox CSP: the page gets an opaque origin, no cookies, no API.
func serveSandboxed(w http.ResponseWriter, r *http.Request, dir, name, csp string) {
	root, err := os.OpenRoot(dir)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer root.Close()
	f, err := root.Open(filepath.FromSlash(name))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	hd := w.Header()
	hd.Set("Content-Security-Policy", csp)
	hd.Set("X-Content-Type-Options", "nosniff")
	hd.Set("Cache-Control", "no-cache")
	// module scripts and fetch from the opaque origin are CORS requests;
	// the capability URL is the access control
	hd.Set("Access-Control-Allow-Origin", "*")
	hd.Set("Cross-Origin-Resource-Policy", "cross-origin")
	http.ServeContent(w, r, st.Name(), st.ModTime(), f)
}

func appCSP(m *apps.Manifest) string {
	connect := "'self'"
	for _, p := range m.Permissions {
		if p == "network" {
			connect = "'self' https: wss:"
		}
	}
	return "sandbox allow-scripts allow-forms allow-modals allow-popups allow-downloads; " +
		"default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; " +
		"img-src 'self' data: blob:" + map[bool]string{true: " https:"}[connect != "'self'"] + "; font-src 'self' data:; media-src 'self' data: blob:; " +
		"connect-src " + connect + "; worker-src 'self' blob:; frame-src 'none'; frame-ancestors 'self'; base-uri 'self'; form-action 'none'"
}

// appUI serves the app's files to its frame (GET /api/apps/{id}/ui/{path...},
// reached through /a/<token>/{path...}).
func (h *handler) appUI(w http.ResponseWriter, r *http.Request) {
	p, ok := apps.Find(h.env.Home, r.PathValue("id"))
	if !ok {
		http.NotFound(w, r)
		return
	}
	if rv := h.apps.revocation(p.Manifest); rv != nil {
		http.Error(w, revokedText(p.Manifest, rv), http.StatusForbidden)
		return
	}
	name := path.Clean("/" + r.PathValue("path"))[1:]
	if name == "" {
		name = p.App.Entry
	}
	if b := path.Base(name); b == "du-app.js" {
		if _, err := os.Stat(filepath.Join(p.Dir, filepath.FromSlash(name))); err != nil {
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			w.Header().Set("Access-Control-Allow-Origin", "*")
			w.Header().Set("Cache-Control", "no-cache")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			io.WriteString(w, appSDK)
			return
		}
	}
	serveSandboxed(w, r, p.Dir, name, appCSP(p.Manifest))
}

func (h *handler) appCatalog(w http.ResponseWriter, r *http.Request) {
	url := os.Getenv("DU_APP_CATALOG")
	if url == "" {
		writeErr(w, badCode("no_catalog", "no app catalog is configured (Settings › Server)"))
		return
	}
	body, err := h.fetchCatalog(r.Context(), url, r.URL.Query().Get("refresh") == "1")
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "catalog: " + err.Error()})
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Write(body)
}

func (h *handler) appStageIcon(w http.ResponseWriter, r *http.Request) {
	h.apps.mu.Lock()
	st, ok := h.apps.stages[r.URL.Query().Get("stage")]
	h.apps.mu.Unlock()
	if !ok || st.manifest.Icon == "" {
		http.NotFound(w, r)
		return
	}
	serveSandboxed(w, r, st.root, st.manifest.Icon, "default-src 'none'; style-src 'unsafe-inline'; sandbox")
}

const maxCatIcon = 256 << 10

// the page only loads images from its own origin
func (h *handler) appCatalogIcon(w http.ResponseWriter, r *http.Request) {
	url := os.Getenv("DU_APP_CATALOG")
	if url == "" {
		http.NotFound(w, r)
		return
	}
	body, err := h.fetchCatalog(r.Context(), url, false)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	var c struct {
		Apps []struct {
			ID   string `json:"id"`
			Icon string `json:"icon"`
		} `json:"apps"`
	}
	json.Unmarshal(body, &c)
	icon := ""
	for _, a := range c.Apps {
		if a.ID == r.URL.Query().Get("id") {
			icon = a.Icon
		}
	}
	if !strings.HasPrefix(icon, "https://") {
		http.NotFound(w, r)
		return
	}
	ps := h.apps
	ps.catMu.Lock()
	ic, ok := ps.catIcons[icon]
	ps.catMu.Unlock()
	if !ok || time.Since(ic.at) > time.Hour {
		data, err := download(r.Context(), icon, maxCatIcon)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		ctype := imageType(data)
		if ctype == "" {
			http.NotFound(w, r)
			return
		}
		ic = catIcon{data: data, ctype: ctype, at: time.Now()}
		ps.catMu.Lock()
		ps.catIcons[icon] = ic
		ps.catMu.Unlock()
	}
	hd := w.Header()
	hd.Set("Content-Type", ic.ctype)
	hd.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
	hd.Set("X-Content-Type-Options", "nosniff")
	hd.Set("Cache-Control", "private, max-age=3600")
	w.Write(ic.data)
}

func imageType(data []byte) string {
	switch t := http.DetectContentType(data); t {
	case "image/png", "image/jpeg", "image/gif", "image/webp":
		return t
	}
	head := strings.ToLower(strings.TrimSpace(strings.TrimPrefix(string(data[:min(len(data), 1024)]), "\ufeff")))
	if (strings.HasPrefix(head, "<svg") || strings.HasPrefix(head, "<?xml")) && strings.Contains(head, "<svg") {
		return "image/svg+xml"
	}
	return ""
}

func (h *handler) fetchCatalog(ctx context.Context, url string, refresh bool) ([]byte, error) {
	ps := h.apps
	ps.catMu.Lock()
	defer ps.catMu.Unlock()
	if ps.catalog != nil && time.Since(ps.catAt) < 10*time.Minute && !refresh {
		return ps.catalog, nil
	}
	body, err := download(ctx, url, 4<<20)
	if err != nil {
		return nil, err
	}
	var c struct {
		Apps []json.RawMessage `json:"apps"`
	}
	if json.Unmarshal(body, &c) != nil || c.Apps == nil {
		return nil, errors.New("not an app index")
	}
	ps.catalog, ps.catAt = body, time.Now()
	if list, err := apps.ParseRevocations(body); err == nil {
		h.setRevocations(list)
	}
	return body, nil
}

var httpClient = &http.Client{Timeout: 5 * time.Minute, CheckRedirect: func(req *http.Request, via []*http.Request) error {
	if req.URL.Scheme != "https" {
		return errors.New("sent to an address that isn't https://")
	}
	if len(via) >= 10 {
		return errors.New("too many redirects")
	}
	return nil
}}

func download(ctx context.Context, url string, limit int64) ([]byte, error) {
	if !strings.HasPrefix(url, "https://") {
		return nil, errors.New("only https:// addresses")
	}
	req, err := http.NewRequestWithContext(ctx, "GET", url, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "desktop-ultra")
	res, err := httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, fmt.Errorf("%s answered %s", req.URL.Host, res.Status)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, errors.New("too big")
	}
	return b, nil
}

func randomID() string {
	var b [12]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// appStage downloads (or copies) an app into a private folder and
// returns its manifest, so the user reviews its permissions first.
//
//	{"url": "https://…/app.tar.gz", "sha256": "…", "id": "…"}  or  {"path": "/home/me/my-app"}
func (h *handler) appStage(w http.ResponseWriter, r *http.Request) {
	var a struct {
		URL    string `json:"url"`
		SHA256 string `json:"sha256"`
		ID     string `json:"id"`
		Path   string `json:"path"`
	}
	if !decode(w, r, &a) {
		return
	}
	ps := h.apps
	ps.mu.Lock()
	if ps.stageDir == "" {
		d, err := os.MkdirTemp("", "desktop-ultra-apps-") // 0700
		if err != nil {
			ps.mu.Unlock()
			writeErr(w, err)
			return
		}
		ps.stageDir = d
	}
	base := ps.stageDir
	ps.mu.Unlock()

	sid := randomID()
	dir := filepath.Join(base, sid)
	if err := os.Mkdir(dir, 0o755); err != nil {
		writeErr(w, err)
		return
	}
	fail := func(msg string) {
		os.RemoveAll(dir)
		writeErr(w, badRequest(msg))
	}
	sum := ""
	switch {
	case a.URL != "":
		data, err := download(r.Context(), a.URL, apps.MaxSize)
		if err != nil {
			fail("download: " + err.Error())
			return
		}
		h := sha256.Sum256(data)
		sum = hex.EncodeToString(h[:])
		if a.SHA256 != "" && !strings.EqualFold(a.SHA256, sum) {
			fail("the download doesn't match its checksum (sha256): it may have been tampered with")
			return
		}
		if err := apps.ExtractTarGz(bytes.NewReader(data), dir); err != nil {
			fail(err.Error())
			return
		}
	case a.Path != "":
		src, err := absPath(a.Path)
		if err != nil {
			fail(err.Error())
			return
		}
		st, err := os.Stat(src)
		if err != nil {
			fail(cleanErr(err))
			return
		}
		if st.IsDir() {
			err = apps.CopyTree(src, filepath.Join(dir, "app"))
		} else {
			var f *os.File
			if f, err = os.Open(src); err == nil {
				err = apps.ExtractTarGz(f, dir)
				f.Close()
			}
		}
		if err != nil {
			fail(err.Error())
			return
		}
	default:
		fail("give an address or a path")
		return
	}
	root := apps.Root(dir)
	m, err := apps.Load(root)
	if err != nil {
		fail(err.Error())
		return
	}
	if a.ID != "" && m.ID != a.ID {
		fail(fmt.Sprintf("this archive contains %s, not %s", m.ID, a.ID))
		return
	}
	if rv := ps.revocation(m); rv != nil {
		fail(revokedText(m, rv))
		return
	}
	ps.mu.Lock()
	ps.stages[sid] = stagedApp{root: root, manifest: m}
	ps.mu.Unlock()
	out := map[string]any{"stage": sid, "manifest": m, "sha256": sum, "permissionText": describeApp(apps.Installed{Manifest: m}).PermissionText, "sandbox": sandbox.Check(), "fullAccount": m.FullAccount()}
	if cur, ok := apps.Find(h.env.Home, m.ID); ok {
		out["installed"] = map[string]any{"version": cur.Version, "scope": cur.Scope, "permissions": cur.Permissions, "fullAccount": cur.FullAccount()}
	}
	writeJSON(w, http.StatusOK, out)
}

// appInstall installs a staged app, for the user or (administrative
// access) for everyone.
func (h *handler) appInstall(w http.ResponseWriter, r *http.Request) {
	var a struct {
		Stage string `json:"stage"`
		Scope string `json:"scope"`
	}
	if !decode(w, r, &a) {
		return
	}
	ps := h.apps
	ps.mu.Lock()
	st, ok := ps.stages[a.Stage]
	ps.mu.Unlock()
	if !ok {
		writeErr(w, badCode("download_expired", "this download expired: start again"))
		return
	}
	id := st.manifest.ID
	ps.stopBackend(id)
	var err error
	switch a.Scope {
	case "user":
		err = apps.Install(st.root, apps.UserDir(h.env.Home), id)
	case "system":
		err = h.adminCall(r.Context(), "app-install", map[string]string{"src": st.root, "id": id}, nil)
	default:
		err = badRequest("scope: user or system")
	}
	if err != nil {
		sysErr(w, err)
		return
	}
	ps.mu.Lock()
	delete(ps.stages, a.Stage)
	ps.mu.Unlock()
	os.RemoveAll(filepath.Dir(st.root))
	writeJSON(w, http.StatusOK, describeApp(apps.Installed{Manifest: st.manifest, Scope: a.Scope}))
}

func (h *handler) appRemove(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	h.apps.stopBackend(id)
	var err error
	switch r.URL.Query().Get("scope") {
	case "user":
		err = apps.Remove(apps.UserDir(h.env.Home), id)
	case "system":
		err = h.adminCall(r.Context(), "app-remove", map[string]string{"id": id}, nil)
	default:
		err = badRequest("scope: user or system")
	}
	if err != nil {
		sysErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type appBackend struct {
	cmd   *exec.Cmd
	done  chan struct{}
	out   *tailBuffer
	proxy *httputil.ReverseProxy
}

func (b *appBackend) alive() bool {
	select {
	case <-b.done:
		return false
	default:
		return true
	}
}

func (b *appBackend) stop() {
	if b.alive() {
		b.cmd.Process.Signal(os.Interrupt)
		select {
		case <-b.done:
		case <-time.After(3 * time.Second):
			b.cmd.Process.Kill()
			<-b.done
		}
	}
}

func (h *handler) backendFor(ctx context.Context, p apps.Installed) (*appBackend, error) {
	ps := h.apps
	defer ps.lockStart(p.ID)()
	ps.mu.Lock()
	b, closed := ps.backends[p.ID], ps.closed
	ps.mu.Unlock()
	if b != nil && b.alive() {
		return b, nil
	}
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	// false when everything was stopped meanwhile
	keep := func(b *appBackend) bool {
		ps.mu.Lock()
		defer ps.mu.Unlock()
		if ps.closed != closed {
			return false
		}
		ps.backends[p.ID] = b
		return true
	}
	dir, err := os.MkdirTemp("", "desktop-ultra-app-") // 0700
	if err != nil {
		return nil, err
	}
	sock := filepath.Join(dir, "backend.sock")
	data := apps.DataDir(h.env.Home, p.ID)
	if err := os.MkdirAll(data, 0o700); err != nil {
		os.RemoveAll(dir)
		return nil, err
	}
	argv := append([]string(nil), p.Backend.Command...)
	if strings.Contains(argv[0], "/") {
		argv[0] = filepath.Join(p.Dir, filepath.FromSlash(strings.TrimPrefix(argv[0], "./")))
	}
	env := append(codeEnv(), "DU_APP_ID="+p.ID, "DU_APP_SOCKET="+sock, "DU_APP_DATA="+data)
	var files []*os.File
	if !p.FullAccount() {
		self, err := os.Executable()
		if err != nil {
			os.RemoveAll(dir)
			return nil, err
		}
		spec := sandbox.Spec{ReadOnly: []string{p.Dir}, ReadWrite: []string{data, dir}, Network: slices.Contains(p.Permissions, "network")}
		if spec.Network {
			f, err := listenFile(sock)
			if err != nil {
				os.RemoveAll(dir)
				return nil, err
			}
			defer f.Close()
			files = []*os.File{f}
			env = append(env, "DU_APP_FD=3")
		}
		argv = append([]string{self}, spec.Args(argv)...)
		env = append(env, "HOME="+data, "TMPDIR="+dir)
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = p.Dir
	cmd.Env = env
	cmd.ExtraFiles = files
	out := &tailBuffer{max: 64 << 10}
	cmd.Stdout, cmd.Stderr = out, out
	cmd.SysProcAttr = codeSysProcAttr()
	cmd.WaitDelay = waitDelay
	if err := cmd.Start(); err != nil {
		os.RemoveAll(dir)
		return nil, fmt.Errorf("could not start the app's program: %w", err)
	}
	b = &appBackend{cmd: cmd, done: make(chan struct{}), out: out}
	go func() {
		cmd.Wait()
		os.RemoveAll(dir)
		close(b.done)
	}()
	b.proxy = &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.Out.URL.Scheme, r.Out.URL.Host, r.Out.Host = "http", "app", "app"
			r.Out.URL.Path = "/" + r.In.PathValue("path")
			r.Out.URL.RawPath = ""
			r.Out.Header.Del("Origin")
			r.Out.Header.Del("X-Desktop-Ultra")
		},
		Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", sock)
		}},
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "the app's program is not answering"})
		},
	}
	deadline := time.Now().Add(20 * time.Second)
	for {
		if c, err := net.DialTimeout("unix", sock, time.Second); err == nil {
			c.Close()
			if !keep(b) {
				b.stop()
				return nil, errors.New("the session is closing")
			}
			return b, nil
		}
		select {
		case <-b.done:
			keep(b) // for its log
			return nil, fmt.Errorf("the app's program stopped: %s", lastLines(out.String(), 5))
		case <-ctx.Done():
			b.stop()
			return nil, ctx.Err()
		case <-time.After(150 * time.Millisecond):
		}
		if time.Now().After(deadline) {
			b.stop()
			return nil, errors.New("the app's program didn't open its socket ($DU_APP_SOCKET) within 20 seconds")
		}
	}
}

// listenFile opens the program's socket for it: with the network, the
// sandbox doesn't let it open one.
func listenFile(path string) (*os.File, error) {
	l, err := net.ListenUnix("unix", &net.UnixAddr{Name: path, Net: "unix"})
	if err != nil {
		return nil, err
	}
	l.SetUnlinkOnClose(false)
	defer l.Close()
	return l.File()
}

// appLog: GET /api/apps/{id}/log, what the app's program last wrote.
func (h *handler) appLog(w http.ResponseWriter, r *http.Request) {
	ps := h.apps
	ps.mu.Lock()
	b := ps.backends[r.PathValue("id")]
	ps.mu.Unlock()
	if b == nil {
		writeJSON(w, http.StatusOK, map[string]any{"running": false, "log": ""})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"running": b.alive(), "log": b.out.String()})
}

// appBackendProxy: /api/apps/{id}/backend/{path...}, called by the
// desktop on behalf of the app's frame.
func (h *handler) appBackendProxy(w http.ResponseWriter, r *http.Request) {
	p, ok := apps.Find(h.env.Home, r.PathValue("id"))
	if !ok || p.Backend == nil {
		writeErr(w, httpError{status: http.StatusNotFound, msg: "this app has no backend", code: "app_no_backend"})
		return
	}
	if rv := h.apps.revocation(p.Manifest); rv != nil {
		h.apps.stopBackend(p.ID)
		writeErr(w, httpError{status: http.StatusForbidden, msg: revokedText(p.Manifest, rv)})
		return
	}
	b, err := h.backendFor(r.Context(), p)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	b.proxy.ServeHTTP(w, r)
}

// appSDK is served as du-app.js to every app frame.
const appSDK = `// Desktop Ultra app SDK: talks to the desktop through postMessage.
(() => {
  let seq = 0;
  const pending = new Map();
  const handlers = {};
  addEventListener("message", (e) => {
    if (e.source !== parent) return;
    const m = e.data;
    if (!m || m.du !== 1) return;
    if (m.reply) {
      const p = pending.get(m.reply);
      if (!p) return;
      pending.delete(m.reply);
      "error" in m ? p.reject(Object.assign(new Error(m.error), m.code ? { code: m.code } : {})) : p.resolve(m.result);
    } else if (m.event) {
      (handlers[m.event] || []).forEach((f) => f(m.data));
    }
  });
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      parent.postMessage({ du: 1, id, method, params }, "*");
    });
  const du = {
    call,
    on(event, f) {
      (handlers[event] = handlers[event] || []).push(f);
    },
    app: {
      info: () => call("app.info"),
      args: () => call("app.args"),
      setTitle: (title) => call("app.setTitle", { title }),
      close: () => call("app.close"),
      // opens the app's window (from a widget, for example)
      open: (args) => call("app.open", args || {}),
    },
    // in a widget: { id, size: "small" | "medium" | "large" }; the "widget" event tells size changes
    widget: { info: () => call("widget.info") },
    fs: {
      list: (path) => call("fs.list", { path }),
      stat: (path) => call("fs.stat", { path }),
      read: (path) => call("fs.read", { path }),
      write: (path, text) => call("fs.write", { path, text }),
      mkdir: (path) => call("fs.mkdir", { path }),
    },
    open: (path) => call("open", { path }),
    notify: (text) => call("notify", { text }),
    dialog: {
      prompt: (title, value, message) => call("dialog.prompt", { title, value, message }),
      confirm: (title, message, ok) => call("dialog.confirm", { title, message, ok }),
      // the file picker: the app may then use what the user picked
      open: (opts = {}) => call("dialog.open", opts),     // { title, directory, extensions, multiple } -> path | null (paths with multiple)
      save: (opts = {}) => call("dialog.save", opts),     // { title, directory, name } -> path | null
      folder: (opts = {}) => call("dialog.folder", opts), // { title, directory } -> path | null
    },
    menus: { set: (menus) => call("menus.set", { menus }) },
    clipboard: { write: (text) => call("clipboard.write", { text }) },
    backend: {
      fetch: (path, init = {}) => call("backend.fetch", { path, method: init.method, body: init.body, contentType: init.contentType }),
      async json(path, init = {}) {
        const body = init.body !== undefined && typeof init.body !== "string" ? JSON.stringify(init.body) : init.body;
        const r = await call("backend.fetch", { path, method: init.method, body, contentType: body !== undefined ? "application/json" : undefined });
        if (r.status >= 400) {
          // {"error", "code", "args"}: code and args let the app say it in its own words
          let j = {};
          try { j = JSON.parse(r.body) || {}; } catch { j = { error: r.body }; }
          throw Object.assign(new Error(j.error || "HTTP " + r.status), { status: r.status, code: j.code, args: j.args });
        }
        return r.body ? JSON.parse(r.body) : null;
      },
    },
  };
  // theme: <html data-theme="dark|light">, kept in sync with the desktop
  du.on("theme", (t) => document.documentElement.setAttribute("data-theme", t.dark ? "dark" : "light"));

  // Translations: the app's texts in locales/<language>.json, English in
  // locales/en.json. du.t("key", { name }) gives a text; elements with
  // data-i18n="key" (data-i18n-title, -placeholder, -aria-label) are filled in.
  let texts = {};
  let english = {};
  let localeReady;
  const localeKnown = new Promise((r) => (localeReady = r));
  du.locale = "en";
  du.on("locale", (l) => {
    du.locale = l.locale;
    document.documentElement.lang = l.locale;
    localeReady();
  });
  const getText = (dict, key) => key.split(".").reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), dict);
  // the app's folder is served at /a/<token>/, whichever page this is
  const appRoot = location.pathname.split("/").slice(0, 3).join("/") + "/";
  const fetchTexts = (lang) =>
    fetch(appRoot + "locales/" + lang + ".json").then((r) => (r.ok ? r.json() : {}), () => ({}));
  du.t = (key, vars) => {
    let v = getText(texts, key);
    if (v === undefined) v = getText(english, key);
    if (v && typeof v === "object") v = v[new Intl.PluralRules(du.locale).select(Number(vars && vars.count) || 0)] ?? v.other;
    if (typeof v !== "string") return key;
    return vars ? v.replace(/\{(\w+)\}/g, (m, n) => (vars[n] === undefined ? m : String(vars[n]))) : v;
  };
  du.i18n = {
    // loads the texts for the desktop's language (once it is known), then
    // fills in data-i18n elements; resolves to the language
    async load() {
      await Promise.race([localeKnown, new Promise((r) => setTimeout(r, 1000))]);
      const base = du.locale.split("-")[0];
      english = await fetchTexts("en");
      texts = du.locale === "en" ? english : await fetchTexts(du.locale).then((t) => (Object.keys(t).length || base === du.locale ? t : fetchTexts(base)));
      du.i18n.apply();
      return du.locale;
    },
    apply(root = document) {
      for (const el of root.querySelectorAll("[data-i18n]")) el.textContent = du.t(el.dataset.i18n);
      for (const attr of ["title", "placeholder", "aria-label"]) {
        for (const el of root.querySelectorAll("[data-i18n-" + attr + "]")) el.setAttribute(attr, du.t(el.getAttribute("data-i18n-" + attr)));
      }
    },
  };
  window.DesktopUltra = du;
  parent.postMessage({ du: 1, ready: true }, "*");
})();
`
