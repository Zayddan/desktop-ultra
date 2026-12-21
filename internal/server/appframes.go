package server

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"

	"desktop-ultra/internal/apps"
)

// App frames: an app's interface runs in a sandboxed iframe with an
// opaque origin, so it carries no cookie. It loads its files through a
// capability URL, /a/<token>/…, bound to one session and one app; the
// worker serves them with a sandbox CSP. Everything else goes through the
// desktop page (postMessage), which checks the app's permissions.

type appFrame struct {
	sess *session
	id   string
}

type appFrames struct {
	mu      sync.Mutex
	byToken map[string]appFrame
	byKey   map[string]string // session id + app id -> token
}

func newAppFrames() *appFrames {
	f := &appFrames{byToken: map[string]appFrame{}, byKey: map[string]string{}}
	go func() {
		for range time.Tick(10 * time.Minute) {
			f.sweep()
		}
	}()
	return f
}

func (f *appFrames) token(sess *session, id string) string {
	f.mu.Lock()
	defer f.mu.Unlock()
	key := sess.id + "\x00" + id
	if t, ok := f.byKey[key]; ok {
		return t
	}
	var b [24]byte
	rand.Read(b[:])
	t := base64.RawURLEncoding.EncodeToString(b[:])
	f.byToken[t] = appFrame{sess, id}
	f.byKey[key] = t
	return t
}

func (f *appFrames) get(t string) (appFrame, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fr, ok := f.byToken[t]
	return fr, ok
}

func (f *appFrames) sweep() {
	f.mu.Lock()
	defer f.mu.Unlock()
	for t, fr := range f.byToken {
		select {
		case <-fr.sess.worker.Done():
			delete(f.byToken, t)
			delete(f.byKey, fr.sess.id+"\x00"+fr.id)
		default:
		}
	}
}

// appFrameURL: POST /api/du/app-frame {"id": "…"} -> {"base": "/a/<token>/"}
func (s *server) appFrameURL(w http.ResponseWriter, r *http.Request) {
	sess := s.current(r)
	if sess == nil {
		apiErr(w, http.StatusUnauthorized, "not_signed_in", "not logged in")
		return
	}
	if r.Header.Get(csrfHeader) == "" {
		apiErr(w, http.StatusForbidden, "csrf", "missing CSRF header")
		return
	}
	var a struct{ ID string }
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&a) != nil || !apps.ValidID(a.ID) {
		apiErr(w, http.StatusBadRequest, "bad_app_id", "invalid app id")
		return
	}
	writeJSON(w, map[string]string{"base": "/a/" + s.frames.token(sess, a.ID) + "/"})
}

// appFiles: GET /a/<token>/<path> -> the session worker's
// /api/apps/<id>/ui/<path>.
func (s *server) appFiles(w http.ResponseWriter, r *http.Request) {
	rest := strings.TrimPrefix(r.URL.Path, "/a/")
	tok, file, _ := strings.Cut(rest, "/")
	fr, ok := s.frames.get(tok)
	if !ok || s.sessions.get(fr.sess.id) != fr.sess {
		http.NotFound(w, r)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "read only", http.StatusMethodNotAllowed)
		return
	}
	r2 := r.Clone(r.Context())
	r2.URL.Path = "/api/apps/" + fr.id + "/ui/" + file
	r2.URL.RawPath = ""
	r2.Header.Del("Cookie")
	fr.sess.worker.ServeHTTP(w, r2)
}
