package worker

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// ---------- Trash (freedesktop.org Trash spec, so other Linux tools agree) ----------

func (h *handler) trashDirs() (files, info string) {
	base := filepath.Join(h.env.Home, ".local", "share", "Trash")
	return filepath.Join(base, "files"), filepath.Join(base, "info")
}

func (h *handler) fsTrash(w http.ResponseWriter, r *http.Request) {
	files, info := h.trashDirs()
	if err := os.MkdirAll(files, 0o700); err != nil {
		writeErr(w, err)
		return
	}
	if err := os.MkdirAll(info, 0o700); err != nil {
		writeErr(w, err)
		return
	}
	h.batch(w, r, func(src, _ string) error {
		if src == "/" || src == h.env.Home {
			return badRequest("refusing to trash " + src)
		}
		if isWithin(src, filepath.Dir(files)) {
			return badRequest("already in the Trash")
		}
		if _, err := os.Lstat(src); err != nil {
			return err
		}
		// Reserve a name by creating the .trashinfo exclusively (as the spec says).
		base := filepath.Base(src)
		for i := 1; i < 10000; i++ {
			name := spaced(base, i)
			f, err := os.OpenFile(filepath.Join(info, name+".trashinfo"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
			if errors.Is(err, fs.ErrExist) {
				continue
			}
			if err != nil {
				return err
			}
			fmt.Fprintf(f, "[Trash Info]\nPath=%s\nDeletionDate=%s\n",
				(&url.URL{Path: src}).EscapedPath(), time.Now().Format("2006-01-02T15:04:05"))
			f.Close()
			if err := moveOne(src, filepath.Join(files, name)); err != nil {
				os.Remove(filepath.Join(info, name+".trashinfo"))
				return err
			}
			return nil
		}
		return fs.ErrExist
	})
}

// fsRestore puts trashed items (given by their path in Trash/files) back.
func (h *handler) fsRestore(w http.ResponseWriter, r *http.Request) {
	files, info := h.trashDirs()
	h.batch(w, r, func(src, _ string) error {
		if filepath.Dir(src) != files {
			return badRequest("not in the Trash: " + src)
		}
		name := filepath.Base(src)
		orig, err := readTrashInfo(filepath.Join(info, name+".trashinfo"))
		if err != nil {
			return err
		}
		if err := os.MkdirAll(filepath.Dir(orig), 0o755); err != nil {
			return err
		}
		if err := moveOne(src, orig); err != nil {
			return err
		}
		return os.Remove(filepath.Join(info, name+".trashinfo"))
	})
}

func readTrashInfo(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		if v, ok := strings.CutPrefix(sc.Text(), "Path="); ok {
			return url.PathUnescape(v)
		}
	}
	return "", errors.New("no Path in " + p)
}

func (h *handler) fsTrashEmpty(w http.ResponseWriter, r *http.Request) {
	files, info := h.trashDirs()
	var errs []string
	for _, dir := range []string{files, info} {
		des, _ := os.ReadDir(dir)
		for _, de := range des {
			if err := os.RemoveAll(filepath.Join(dir, de.Name())); err != nil {
				errs = append(errs, cleanErr(err))
			}
		}
	}
	if len(errs) > 0 {
		writeJSON(w, http.StatusMultiStatus, map[string]any{"error": strings.Join(errs, "\n")})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (h *handler) fsTrashInfo(w http.ResponseWriter, r *http.Request) {
	files, _ := h.trashDirs()
	des, _ := os.ReadDir(files)
	writeJSON(w, http.StatusOK, map[string]any{"path": files, "count": len(des)})
}

const (
	maxSearchResults = 60
	maxSearchVisits  = 50000
	searchTimeout    = 3 * time.Second
)

// fsSearch finds names containing q (case-insensitive) under root (default
// home), skipping hidden directories. Bounded in results, visits and time.
func (h *handler) fsSearch(w http.ResponseWriter, r *http.Request) {
	q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	if q == "" {
		writeJSON(w, http.StatusOK, map[string]any{"results": []entry{}})
		return
	}
	root := h.env.Home
	if rt := r.URL.Query().Get("root"); rt != "" {
		p, err := absPath(rt)
		if err != nil {
			writeErr(w, err)
			return
		}
		root = p
	}
	deadline := time.Now().Add(searchTimeout)
	results := []entry{}
	visits := 0
	stop := errors.New("stop")
	filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		visits++
		if visits > maxSearchVisits || len(results) >= maxSearchResults || time.Now().After(deadline) {
			return stop
		}
		if err != nil {
			if d != nil && d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if p == root {
			return nil
		}
		name := d.Name()
		if strings.HasPrefix(name, ".") {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if strings.Contains(strings.ToLower(name), q) {
			results = append(results, makeEntry(filepath.Dir(p), name))
		}
		return nil
	})
	writeJSON(w, http.StatusOK, map[string]any{"results": results, "truncated": visits > maxSearchVisits || len(results) >= maxSearchResults})
}

const maxThumbSize = 25 << 20

// fsThumb serves raster images inline so the UI can show previews. The
// type is sniffed from the content (never trusted from the name), SVG is
// excluded (it can carry script), and a sandbox CSP is added anyway.
func (h *handler) fsThumb(w http.ResponseWriter, r *http.Request) {
	p, err := absPath(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	f, err := os.Open(p)
	if err != nil {
		writeErr(w, err)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || st.IsDir() || st.Size() > maxThumbSize {
		writeErr(w, httpError{http.StatusUnsupportedMediaType, "not a previewable image"})
		return
	}
	head := make([]byte, 512)
	n, _ := io.ReadFull(f, head)
	ctype := http.DetectContentType(head[:n])
	switch ctype {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp":
	default:
		writeErr(w, httpError{http.StatusUnsupportedMediaType, "not a previewable image"})
		return
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		writeErr(w, err)
		return
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	w.Header().Set("Cache-Control", "private, max-age=60")
	http.ServeContent(w, r, "", st.ModTime(), f)
}

// ---------- per-user UI preferences (~/.config/desktop-ultra/<name>.json) ----------

var prefNameRE = regexp.MustCompile(`^[a-z0-9-]{1,40}$`)

func (h *handler) prefPath(r *http.Request) (string, error) {
	name := r.PathValue("name")
	if !prefNameRE.MatchString(name) {
		return "", badRequest("bad preference name")
	}
	return filepath.Join(h.env.Home, ".config", "desktop-ultra", name+".json"), nil
}

func (h *handler) prefGet(w http.ResponseWriter, r *http.Request) {
	p, err := h.prefPath(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	data, err := os.ReadFile(p)
	if errors.Is(err, fs.ErrNotExist) || (err == nil && !json.Valid(data)) {
		data = []byte("{}")
	} else if err != nil {
		writeErr(w, err)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.Write(data)
}

func (h *handler) prefPut(w http.ResponseWriter, r *http.Request) {
	p, err := h.prefPath(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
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
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
