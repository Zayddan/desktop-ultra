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

	"desktop-ultra/internal/safefile"
	"desktop-ultra/internal/sysmgr"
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
			return badCode("trash_refused", "refusing to trash "+src, "path", src)
		}
		if isWithin(src, filepath.Dir(files)) {
			return badCode("already_in_trash", "already in the Trash")
		}
		if _, err := os.Lstat(src); err != nil {
			return err
		}
		if m := sysmgr.MountUnder(src); m != "" {
			return stillMounted(m)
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
			return badCode("not_in_trash", "not in the Trash: "+src, "path", src)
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
	if err := sc.Err(); err != nil {
		return "", err
	}
	return "", errors.New("no Path in " + p)
}

// fsTrashDelete deletes trashed items (given by their path in Trash/files).
func (h *handler) fsTrashDelete(w http.ResponseWriter, r *http.Request) {
	var req batchReq
	if err := readJSON(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	files, _ := h.trashDirs()
	var names []string
	for _, p := range req.Paths {
		src, err := absPath(p)
		if err != nil {
			writeErr(w, err)
			return
		}
		if filepath.Dir(src) != files {
			writeErr(w, badCode("not_in_trash", "not in the Trash: "+src, "path", src))
			return
		}
		names = append(names, filepath.Base(src))
	}
	h.deleteTrashed(w, r, names)
}

func (h *handler) fsTrashEmpty(w http.ResponseWriter, r *http.Request) {
	files, info := h.trashDirs()
	var names []string
	des, _ := os.ReadDir(files)
	for _, de := range des {
		names = append(names, de.Name())
	}
	// what is left of items deleted by other means
	des, _ = os.ReadDir(info)
	for _, de := range des {
		name := strings.TrimSuffix(de.Name(), ".trashinfo")
		if _, err := os.Lstat(filepath.Join(files, name)); errors.Is(err, fs.ErrNotExist) {
			os.Remove(filepath.Join(info, de.Name()))
		}
	}
	h.deleteTrashed(w, r, names)
}

// deleteTrashed deletes what the account can, then the rest with
// administrative access: a folder in the Trash may hold files of root or of
// a container. An item already gone is not an error, as the page asks again
// for the same ones once access is unlocked.
func (h *handler) deleteTrashed(w http.ResponseWriter, r *http.Request, names []string) {
	files, info := h.trashDirs()
	var errs, denied []string
	for _, name := range names {
		// mounted there since: emptying the Trash would empty the drive
		if m := sysmgr.MountUnder(filepath.Join(files, name)); m != "" {
			errs = append(errs, m+" is still mounted: unmount it first")
			continue
		}
		err := os.RemoveAll(filepath.Join(files, name))
		switch {
		case errors.Is(err, fs.ErrPermission):
			denied = append(denied, name)
		case err != nil:
			errs = append(errs, cleanErr(err))
		}
	}
	var adminErr error
	if len(denied) > 0 {
		adminErr = h.adminCall(r.Context(), "trash-delete", map[string]any{"dir": files, "names": denied}, nil)
	}
	for _, name := range names {
		// kept with an item that is still there, to put it back
		if _, err := os.Lstat(filepath.Join(files, name)); errors.Is(err, fs.ErrNotExist) {
			os.Remove(filepath.Join(info, name+".trashinfo"))
		}
	}
	if errors.Is(adminErr, errAdminRequired) {
		writeErr(w, adminErr)
		return
	}
	if adminErr != nil {
		errs = append(errs, cleanErr(adminErr))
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
		writeErr(w, httpError{status: http.StatusUnsupportedMediaType, msg: "not a previewable image", code: "not_previewable"})
		return
	}
	head := make([]byte, 512)
	n, _ := io.ReadFull(f, head)
	ctype := http.DetectContentType(head[:n])
	switch ctype {
	case "image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp":
	default:
		writeErr(w, httpError{status: http.StatusUnsupportedMediaType, msg: "not a previewable image", code: "not_previewable"})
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
	// prefGet answers {} for a file it can't read, and this would replace it
	if old, err := os.ReadFile(p); err == nil && len(old) > 0 && !json.Valid(old) {
		if err := os.Rename(p, p+".unreadable"); err != nil {
			writeErr(w, err)
			return
		}
	}
	if err := safefile.Write(p, data, 0o600); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}
