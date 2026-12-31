package worker

import (
	"cmp"
	"crypto/rand"
	"errors"
	"io"
	"io/fs"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// An upload is made of many small requests, since proxies limit the size of
// one (100 MB for Cloudflare, 1 MB for nginx by default) or its duration.
// Small files travel together, a big one in chunks. The browser sends a
// request again when it doesn't know whether it arrived: each one can be
// repeated without harm.

const (
	uploadTemp = ".desktop-ultra-upload-"
	uploadIdle = time.Hour
)

type uploads struct {
	mu   sync.Mutex
	byID map[string]*upload
}

type upload struct {
	dir string
	// a single request: nothing comes twice, two files of the same name are two files
	once bool
	// drops the upload when the browser is gone
	idle *time.Timer

	mu sync.Mutex
	// dropped folder → its name here: "Photos" may have become "Photos (2)"
	roots  map[string]string
	saved  []string
	done   map[string]bool
	chunks map[string]*chunked
	ended  bool
}

type chunked struct {
	f             *os.File
	written, size int64
}

func newUpload(dir string) *upload {
	return &upload{dir: dir, roots: map[string]string{}, done: map[string]bool{}, chunks: map[string]*chunked{}}
}

func (us *uploads) get(id string) (*upload, error) {
	us.mu.Lock()
	defer us.mu.Unlock()
	u := us.byID[id]
	if u == nil {
		return nil, errUploadLost()
	}
	u.idle.Reset(uploadIdle)
	return u, nil
}

func errUploadLost() error {
	return codedError(http.StatusNotFound, "upload_lost", "this upload was interrupted: start it again", nil)
}

func (us *uploads) drop(id string) {
	us.mu.Lock()
	u := us.byID[id]
	delete(us.byID, id)
	us.mu.Unlock()
	if u != nil {
		u.idle.Stop()
		u.end()
	}
}

func (us *uploads) close() {
	us.mu.Lock()
	all := us.byID
	us.byID = nil
	us.mu.Unlock()
	for _, u := range all {
		u.idle.Stop()
		u.end()
	}
}

// end deletes what is only half here.
func (u *upload) end() {
	u.mu.Lock()
	defer u.mu.Unlock()
	u.ended = true
	for _, c := range u.chunks {
		c.f.Close()
		os.Remove(c.f.Name())
	}
	clear(u.chunks)
}

func (u *upload) temp() (*os.File, error) {
	return os.OpenFile(filepath.Join(u.dir, uploadTemp+rand.Text()), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
}

// folder makes a dropped folder. Only top-level names are renamed on conflict.
// Caller holds mu.
func (u *upload) folder(parts []string) (string, error) {
	top, ok := u.roots[parts[0]]
	if !ok {
		p, err := mkdirUnique(u.dir, parts[0])
		if err != nil {
			return "", err
		}
		top = filepath.Base(p)
		u.roots[parts[0]] = top
		u.saved = append(u.saved, top)
	}
	p := filepath.Join(append([]string{u.dir, top}, parts[1:]...)...)
	return p, os.MkdirAll(p, 0o755)
}

// place gives a file that is complete its name. Caller holds mu.
func (u *upload) place(temp string, parts []string) error {
	parent := u.dir
	if len(parts) > 1 {
		var err error
		if parent, err = u.folder(parts[:len(parts)-1]); err != nil {
			return err
		}
	}
	dst, f, err := createUnique(parent, parts[len(parts)-1])
	if err != nil {
		return err
	}
	f.Close()
	if err := os.Rename(temp, dst); err != nil {
		os.Remove(dst)
		return err
	}
	if len(parts) == 1 {
		u.saved = append(u.saved, filepath.Base(dst))
	}
	return nil
}

func (u *upload) entries() []entry {
	u.mu.Lock()
	defer u.mu.Unlock()
	out := []entry{}
	for _, name := range u.saved {
		out = append(out, makeEntry(u.dir, name))
	}
	return out
}

// receive reads files sent together: "dir" fields name folders, "path" fields
// name the next "file" part.
func (u *upload) receive(mr *multipart.Reader) error {
	var next string
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return errCut(err)
		}
		switch part.FormName() {
		case "dir", "path":
			v, err := io.ReadAll(io.LimitReader(part, 4097))
			if err != nil {
				return errCut(err)
			}
			parts, ok := relParts(string(v))
			if len(v) > 4096 || !ok {
				return badRequest("bad path")
			}
			if part.FormName() == "path" {
				next = string(v)
				continue
			}
			u.mu.Lock()
			_, err = u.folder(parts)
			u.mu.Unlock()
			if err != nil {
				return err
			}
			continue
		}
		path := cmp.Or(next, part.FileName())
		next = ""
		parts, ok := relParts(path)
		if !ok {
			continue
		}
		if err := u.store(part, path, parts); err != nil {
			return err
		}
	}
}

func (u *upload) store(from io.Reader, path string, parts []string) error {
	f, err := u.temp()
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = io.Copy(f, from)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return errCut(err)
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.ended {
		return errUploadLost()
	}
	if u.done[path] && !u.once {
		return nil
	}
	if err := u.place(f.Name(), parts); err != nil {
		return err
	}
	u.done[path] = true
	return nil
}

// errCut tells the browser to send the request again, unless it is the disk
// that failed.
func errCut(err error) error {
	var disk *fs.PathError
	if errors.As(err, &disk) {
		return err
	}
	return codedError(http.StatusRequestTimeout, "network", "the upload was cut", nil)
}

// chunk writes length bytes of a file at offset. The same chunk may come
// twice, even at once: it is the same bytes, at the same place.
func (u *upload) chunk(from io.Reader, path string, parts []string, offset, length, size int64) error {
	u.mu.Lock()
	c, err := u.open(path, offset, size)
	u.mu.Unlock()
	if err != nil || c == nil {
		return err
	}
	n, err := io.Copy(io.NewOffsetWriter(c.f, offset), io.LimitReader(from, length))
	u.mu.Lock()
	defer u.mu.Unlock()
	switch {
	case u.done[path]:
		return nil
	case u.ended:
		return errUploadLost()
	case err != nil:
		return errCut(err)
	case n < length:
		return errCut(io.ErrUnexpectedEOF)
	}
	c.written = max(c.written, offset+length)
	if c.written < size {
		return nil
	}
	delete(u.chunks, path)
	defer os.Remove(c.f.Name())
	if err := c.f.Close(); err != nil {
		return err
	}
	if err := u.place(c.f.Name(), parts); err != nil {
		return err
	}
	u.done[path] = true
	return nil
}

// open returns the file a chunk goes to, nil if it is complete already.
// Caller holds mu.
func (u *upload) open(path string, offset, size int64) (*chunked, error) {
	if u.done[path] {
		return nil, nil
	}
	c := u.chunks[path]
	if u.ended || c == nil && offset > 0 {
		return nil, errUploadLost()
	}
	if c == nil {
		if total, free := diskUsage(u.dir); total > 0 && uint64(size) > free {
			return nil, &fs.PathError{Op: "write", Path: filepath.Join(u.dir, filepath.Base(path)), Err: syscall.ENOSPC}
		}
		f, err := u.temp()
		if err != nil {
			return nil, err
		}
		c = &chunked{f: f, size: size}
		u.chunks[path] = c
	}
	if c.size != size || offset > c.written {
		return nil, badRequest("this chunk doesn't follow the previous one")
	}
	return c, nil
}

// answer reads what is left of the body first: a proxy may otherwise report a
// broken connection instead of the error.
func answer(w http.ResponseWriter, r *http.Request, err error) {
	io.Copy(io.Discard, r.Body)
	if err != nil {
		writeErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *handler) uploadBegin(w http.ResponseWriter, r *http.Request) {
	dir, err := absPath(r.URL.Query().Get("dir"))
	if err != nil {
		writeErr(w, err)
		return
	}
	// left by a worker that was killed
	names, _ := os.ReadDir(dir)
	for _, e := range names {
		if !strings.HasPrefix(e.Name(), uploadTemp) {
			continue
		}
		if st, err := e.Info(); err == nil && st.Mode().IsRegular() && time.Since(st.ModTime()) > 24*time.Hour {
			os.Remove(filepath.Join(dir, e.Name()))
		}
	}
	id := rand.Text()
	u := newUpload(dir)
	h.uploads.mu.Lock()
	if h.uploads.byID == nil {
		h.uploads.byID = map[string]*upload{}
	}
	h.uploads.byID[id] = u
	u.idle = time.AfterFunc(uploadIdle, func() { h.uploads.drop(id) })
	h.uploads.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]string{"id": id})
}

func (h *handler) uploadFiles(w http.ResponseWriter, r *http.Request) {
	u, err := h.uploads.get(r.PathValue("id"))
	if err != nil {
		answer(w, r, err)
		return
	}
	mr, err := r.MultipartReader()
	if err != nil {
		answer(w, r, badRequest("expected multipart/form-data"))
		return
	}
	answer(w, r, u.receive(mr))
}

func (h *handler) uploadChunk(w http.ResponseWriter, r *http.Request) {
	u, err := h.uploads.get(r.PathValue("id"))
	if err != nil {
		answer(w, r, err)
		return
	}
	q := r.URL.Query()
	parts, ok := relParts(q.Get("path"))
	offset, err1 := strconv.ParseInt(q.Get("offset"), 10, 64)
	length, err2 := strconv.ParseInt(q.Get("length"), 10, 64)
	size, err3 := strconv.ParseInt(q.Get("size"), 10, 64)
	if !ok || errors.Join(err1, err2, err3) != nil || offset < 0 || length <= 0 || size <= 0 || offset > size || length > size-offset {
		answer(w, r, badRequest("bad chunk"))
		return
	}
	answer(w, r, u.chunk(r.Body, q.Get("path"), parts, offset, length, size))
}

// uploadFinish may be asked twice too: the upload is forgotten later, on idle.
func (h *handler) uploadFinish(w http.ResponseWriter, r *http.Request) {
	u, err := h.uploads.get(r.PathValue("id"))
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"saved": u.entries()})
}

func (h *handler) uploadDrop(w http.ResponseWriter, r *http.Request) {
	h.uploads.drop(r.PathValue("id"))
	w.WriteHeader(http.StatusNoContent)
}

// fsUpload is an upload in a single request.
func (h *handler) fsUpload(w http.ResponseWriter, r *http.Request) {
	dir, err := absPath(r.URL.Query().Get("dir"))
	if err != nil {
		writeErr(w, err)
		return
	}
	mr, err := r.MultipartReader()
	if err != nil {
		writeErr(w, badRequest("expected multipart/form-data"))
		return
	}
	u := newUpload(dir)
	u.once = true
	if err := u.receive(mr); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"saved": u.entries()})
}
