package worker

import (
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// Drafts: the text an editor window holds and hasn't saved, kept so that a
// reload, or another computer, gets it back. Untouched for draftTTL: gone.
const draftTTL = 7 * 24 * time.Hour

var draftIDRe = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

func (h *handler) draftDir() string {
	return filepath.Join(h.env.Home, ".local", "state", "desktop-ultra", "drafts")
}

func (h *handler) draftPath(r *http.Request) (string, error) {
	id := r.PathValue("id")
	if !draftIDRe.MatchString(id) {
		return "", badRequest("bad draft id")
	}
	return filepath.Join(h.draftDir(), id+".json"), nil
}

func (h *handler) draftGet(w http.ResponseWriter, r *http.Request) {
	p, err := h.draftPath(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	st, err := os.Stat(p)
	if err == nil && time.Since(st.ModTime()) > draftTTL {
		os.Remove(p)
		err = fs.ErrNotExist
	}
	var data []byte
	if err == nil {
		data, err = os.ReadFile(p)
	}
	if errors.Is(err, fs.ErrNotExist) || (err == nil && !json.Valid(data)) {
		writeErr(w, httpError{status: http.StatusNotFound, msg: "no draft", code: "no_draft"})
		return
	} else if err != nil {
		writeErr(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(data)
}

func (h *handler) draftPut(w http.ResponseWriter, r *http.Request) {
	p, err := h.draftPath(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 2*maxReadSize))
	if err != nil || !json.Valid(data) {
		writeErr(w, badRequest("invalid JSON"))
		return
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		writeErr(w, err)
		return
	}
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		writeErr(w, err)
		return
	}
	if err := os.Rename(tmp, p); err != nil {
		os.Remove(tmp)
		writeErr(w, err)
		return
	}
	h.pruneDrafts()
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (h *handler) draftDelete(w http.ResponseWriter, r *http.Request) {
	p, err := h.draftPath(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	if err := os.Remove(p); err != nil && !errors.Is(err, fs.ErrNotExist) {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// pruneDrafts removes the drafts of windows nobody came back to.
func (h *handler) pruneDrafts() {
	dir := h.draftDir()
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		if info, err := e.Info(); err == nil && time.Since(info.ModTime()) > draftTTL {
			os.Remove(filepath.Join(dir, e.Name()))
		}
	}
}
