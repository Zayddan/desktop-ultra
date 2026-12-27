package worker

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"desktop-ultra/internal/sysmgr"
)

const (
	maxReadSize  = 10 << 20 // text editor limit
	maxWriteSize = 50 << 20
)

type entry struct {
	Name   string `json:"name"`
	Path   string `json:"path"`
	Dir    bool   `json:"dir"`
	Link   bool   `json:"link"`
	Target string `json:"target,omitempty"` // what a link points to, absolute
	Broken bool   `json:"broken,omitempty"`
	Size   int64  `json:"size"`
	Mode   string `json:"mode"`
	Mtime  int64  `json:"mtime"` // unix milliseconds
}

func absPath(p string) (string, error) {
	if p == "" {
		return "", badRequest("missing path")
	}
	if strings.ContainsRune(p, 0) {
		return "", badRequest("invalid path")
	}
	if !filepath.IsAbs(p) {
		return "", badCode("path_not_absolute", "path must be absolute")
	}
	return filepath.Clean(p), nil
}

func makeEntry(dir, name string) entry {
	p := filepath.Join(dir, name)
	e := entry{Name: name, Path: p}
	li, err := os.Lstat(p)
	if err != nil {
		e.Broken = true
		return e
	}
	e.Mode = li.Mode().String()
	e.Size = li.Size()
	e.Mtime = li.ModTime().UnixMilli()
	e.Dir = li.IsDir()
	if li.Mode()&fs.ModeSymlink != 0 {
		e.Link = true
		if t, err := os.Readlink(p); err == nil {
			if !filepath.IsAbs(t) {
				t = filepath.Join(dir, t)
			}
			e.Target = filepath.Clean(t)
		}
		if ti, err := os.Stat(p); err == nil {
			e.Dir = ti.IsDir()
			if !e.Dir {
				e.Size = ti.Size()
			}
		} else {
			e.Broken = true
		}
	}
	return e
}

func (h *handler) fsList(w http.ResponseWriter, r *http.Request) {
	dir, err := absPath(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	des, err := os.ReadDir(dir)
	if err != nil {
		writeErr(w, err)
		return
	}
	entries := make([]entry, 0, len(des))
	for _, de := range des {
		entries = append(entries, makeEntry(dir, de.Name()))
	}
	parent := filepath.Dir(dir)
	if parent == dir {
		parent = ""
	}
	writeJSON(w, http.StatusOK, map[string]any{"path": dir, "parent": parent, "entries": entries})
}

// fsCounts says how many items each folder in path holds, the way file
// managers show a folder's size: reading one level is cheap, its weight isn't.
// Asked once per folder, not with each listing, which is read again often.
func (h *handler) fsCounts(w http.ResponseWriter, r *http.Request) {
	dir, err := absPath(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	des, err := os.ReadDir(dir)
	if err != nil {
		writeErr(w, err)
		return
	}
	var (
		mu     sync.Mutex
		counts = map[string]int{}
		wg     sync.WaitGroup
		jobs   = make(chan string)
	)
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for p := range jobs {
				if n, ok := countItems(p); ok {
					mu.Lock()
					counts[p] = n
					mu.Unlock()
				}
			}
		}()
	}
	for _, de := range des {
		if de.IsDir() && r.Context().Err() == nil {
			jobs <- filepath.Join(dir, de.Name())
		}
	}
	close(jobs)
	wg.Wait()
	writeJSON(w, http.StatusOK, counts)
}

// countItems counts what Files shows of a folder: hidden items aside.
func countItems(dir string) (int, bool) {
	f, err := os.Open(dir)
	if err != nil {
		return 0, false
	}
	defer f.Close()
	n := 0
	for {
		names, err := f.Readdirnames(1024)
		for _, name := range names {
			if !strings.HasPrefix(name, ".") {
				n++
			}
		}
		if err != nil {
			return n, true
		}
	}
}

func (h *handler) fsStat(w http.ResponseWriter, r *http.Request) {
	p, err := absPath(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	if _, err := os.Lstat(p); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, makeEntry(filepath.Dir(p), filepath.Base(p)))
}

// fsDownload streams a file (with Range support) or a directory as a zip.
// Always served as an attachment so user content never renders as HTML
// on the desktop's origin.
func (h *handler) fsDownload(w http.ResponseWriter, r *http.Request) {
	p, err := absPath(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	st, err := os.Stat(p)
	if err != nil {
		writeErr(w, err)
		return
	}
	if st.IsDir() {
		w.Header().Set("Content-Type", "application/zip")
		w.Header().Set("Content-Disposition", attachment(filepath.Base(p)+".zip"))
		zipDir(w, p)
		return
	}
	f, err := os.Open(p)
	if err != nil {
		writeErr(w, err)
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", attachment(filepath.Base(p)))
	http.ServeContent(w, r, "", st.ModTime(), f)
}

func attachment(name string) string {
	return mime.FormatMediaType("attachment", map[string]string{"filename": name}) +
		"; filename*=UTF-8''" + url.PathEscape(name)
}

func zipDir(w io.Writer, root string) {
	zw := zip.NewWriter(w)
	defer zw.Close()
	_, _ = zipTree(zw, root, "", false)
}

func (h *handler) fsRead(w http.ResponseWriter, r *http.Request) {
	p, err := absPath(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	st, err := os.Stat(p)
	if err != nil {
		writeErr(w, err)
		return
	}
	if st.IsDir() {
		writeErr(w, badCode("is_directory", "is a directory"))
		return
	}
	if st.Size() > maxReadSize {
		writeErr(w, httpError{status: http.StatusRequestEntityTooLarge, msg: "file too large for the editor", code: "file_too_large"})
		return
	}
	data, err := os.ReadFile(p)
	if err != nil {
		writeErr(w, err)
		return
	}
	if !isText(data) {
		writeErr(w, httpError{status: http.StatusUnsupportedMediaType, msg: "binary file", code: "binary_file"})
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("ETag", etag(sha256.Sum256(data)))
	w.Write(data)
}

// etag is the version of a file's content. A hash, not the mtime: two saves
// within the same second, or a tool that restores the mtime, still differ.
func etag(sum [sha256.Size]byte) string { return `"` + hex.EncodeToString(sum[:16]) + `"` }

func fileETag(p string) (string, error) {
	f, err := os.Open(p)
	if err != nil {
		return "", err
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", err
	}
	var sum [sha256.Size]byte
	h.Sum(sum[:0])
	return etag(sum), nil
}

// isText reports whether data looks like UTF-8 text. Anything else (binary,
// Latin-1...) is refused by the editor: saving it back as UTF-8 would
// silently corrupt the file.
func isText(data []byte) bool {
	return bytes.IndexByte(data, 0) < 0 && utf8.Valid(data)
}

func (h *handler) fsWrite(w http.ResponseWriter, r *http.Request) {
	p, err := absPath(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	// all of it first: a connection that drops must not leave half a file
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxWriteSize))
	if err != nil {
		var big *http.MaxBytesError
		if errors.As(err, &big) {
			err = httpError{status: http.StatusRequestEntityTooLarge, msg: "file too large for the editor", code: "file_too_large"}
		}
		writeErr(w, err)
		return
	}
	var f *os.File
	switch {
	case r.URL.Query().Get("unique") == "1":
		// new document: "untitled.txt" → "untitled 2.txt"… if taken
		dir, name := filepath.Dir(p), filepath.Base(p)
		for i := 1; i < 1000; i++ {
			p = filepath.Join(dir, spaced(name, i))
			if f, err = os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644); !errors.Is(err, fs.ErrExist) {
				break
			}
		}
	case r.URL.Query().Get("create") == "1":
		f, err = os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	default:
		// If-Match: only replace the version the client read, so a save
		// doesn't silently undo what another session wrote meanwhile.
		if want := r.Header.Get("If-Match"); want != "" {
			cur, err := fileETag(p)
			if errors.Is(err, fs.ErrNotExist) {
				writeJSON(w, http.StatusPreconditionFailed, map[string]string{"error": "the file was deleted since it was opened", "code": "deleted"})
				return
			}
			if err != nil {
				writeErr(w, err)
				return
			}
			if cur != want {
				writeJSON(w, http.StatusPreconditionFailed, map[string]string{"error": "the file was changed since it was opened", "code": "changed"})
				return
			}
		}
		// in place (not temp+rename) to keep owner, mode and links
		f, err = os.OpenFile(p, os.O_WRONLY|os.O_CREATE, 0o644)
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	err = replaceContent(f, data)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	w.Header().Set("ETag", etag(sha256.Sum256(data)))
	writeJSON(w, http.StatusOK, makeEntry(filepath.Dir(p), filepath.Base(p)))
}

// replaceContent makes data the content of f. What makes the file longer is
// written first: on a full disk it fails there, and the file is as it was.
func replaceContent(f *os.File, data []byte) error {
	st, err := f.Stat()
	if err != nil {
		return err
	}
	if !st.Mode().IsRegular() {
		_, err := f.Write(data)
		return err
	}
	old, n := st.Size(), int64(len(data))
	if n > old {
		if _, err := f.WriteAt(data[old:], old); err != nil {
			f.Truncate(old)
			return err
		}
	}
	if head := data[:min(old, n)]; len(head) > 0 {
		if _, err := f.WriteAt(head, 0); err != nil {
			return err
		}
	}
	if n < old {
		if err := f.Truncate(n); err != nil {
			return err
		}
	}
	// some file systems only find out now that they are full; those of the
	// kernel (/proc, /sys) have nothing to sync
	if err := f.Sync(); err != nil && !errors.Is(err, syscall.EINVAL) {
		return err
	}
	return nil
}

// A dropped folder arrives as "dir" fields and "path" fields naming the next
// "file" part. Only top-level names are renamed on conflict ("Photos (2)").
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
	var saved []entry
	roots := map[string]string{}
	folder := func(parts []string) (string, error) {
		top, ok := roots[parts[0]]
		if !ok {
			p, err := mkdirUnique(dir, parts[0])
			if err != nil {
				return "", err
			}
			top = filepath.Base(p)
			roots[parts[0]] = top
			saved = append(saved, makeEntry(dir, top))
		}
		p := filepath.Join(append([]string{dir, top}, parts[1:]...)...)
		return p, os.MkdirAll(p, 0o755)
	}
	var next []string
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			writeErr(w, badRequest("bad multipart body"))
			return
		}
		switch part.FormName() {
		case "dir", "path":
			v, err := io.ReadAll(io.LimitReader(part, 4097))
			part.Close()
			parts, ok := relParts(string(v))
			if err != nil || len(v) > 4096 || !ok {
				writeErr(w, badRequest("bad path"))
				return
			}
			if part.FormName() == "path" {
				next = parts
				continue
			}
			if _, err := folder(parts); err != nil {
				writeErr(w, err)
				return
			}
			continue
		}
		parts := next
		next = nil
		if parts == nil {
			name := filepath.Base(filepath.FromSlash(part.FileName()))
			if part.FileName() == "" || name == "." || name == ".." || name == string(filepath.Separator) {
				part.Close()
				continue
			}
			parts = []string{name}
		}
		parent := dir
		if len(parts) > 1 {
			if parent, err = folder(parts[:len(parts)-1]); err != nil {
				part.Close()
				writeErr(w, err)
				return
			}
		}
		dst, f, err := createUnique(parent, parts[len(parts)-1])
		if err != nil {
			part.Close()
			writeErr(w, err)
			return
		}
		_, err = io.Copy(f, part)
		cerr := f.Close()
		part.Close()
		if err == nil {
			err = cerr
		}
		if err != nil {
			os.Remove(dst)
			writeErr(w, err)
			return
		}
		if len(parts) == 1 {
			saved = append(saved, makeEntry(dir, filepath.Base(dst)))
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"saved": saved})
}

func relParts(p string) ([]string, bool) {
	parts := strings.Split(p, "/")
	for _, s := range parts {
		if s == "" || s == "." || s == ".." || strings.ContainsAny(s, "\\\x00") {
			return nil, false
		}
	}
	return parts, true
}

func mkdirUnique(dir, name string) (string, error) {
	for i := 1; i < 1000; i++ {
		p := filepath.Join(dir, name)
		if i > 1 {
			p = fmt.Sprintf("%s (%d)", p, i) // a folder has no extension
		}
		err := os.Mkdir(p, 0o755)
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		return p, err
	}
	return "", fs.ErrExist
}

// createUnique creates dir/name, or "name (2).ext"... if it exists.
func createUnique(dir, name string) (string, *os.File, error) {
	for i := 1; i < 1000; i++ {
		p := filepath.Join(dir, numbered(name, i))
		f, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		return p, f, err
	}
	return "", nil, fs.ErrExist
}

func uniquePath(dir, name string) string {
	for i := 1; ; i++ {
		p := filepath.Join(dir, numbered(name, i))
		if _, err := os.Lstat(p); errors.Is(err, fs.ErrNotExist) {
			return p
		}
	}
}

func numbered(name string, i int) string {
	if i == 1 {
		return name
	}
	ext := filepath.Ext(name)
	if ext == name || strings.HasPrefix(name, ".") && strings.Count(name, ".") == 1 {
		ext = "" // ".bashrc" has no extension
	}
	return fmt.Sprintf("%s (%d)%s", strings.TrimSuffix(name, ext), i, ext)
}

// spaced numbers a name the way desktop file managers do for new items:
// "untitled folder", "untitled folder 2", "untitled 2.txt".
func spaced(name string, i int) string {
	if i == 1 {
		return name
	}
	ext := filepath.Ext(name)
	if ext == name {
		ext = ""
	}
	return fmt.Sprintf("%s %d%s", strings.TrimSuffix(name, ext), i, ext)
}

func (h *handler) fsMkdir(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path    string
		Unique  bool // "untitled folder" → "untitled folder 2"… if taken
		Parents bool // like mkdir -p
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	p, err := absPath(req.Path)
	if err != nil {
		writeErr(w, err)
		return
	}
	switch {
	case req.Parents:
		err = os.MkdirAll(p, 0o755)
	case req.Unique:
		dir, name := filepath.Dir(p), filepath.Base(p)
		for i := 1; i < 1000; i++ {
			p = filepath.Join(dir, spaced(name, i))
			if err = os.Mkdir(p, 0o755); !errors.Is(err, fs.ErrExist) {
				break
			}
		}
	default:
		err = os.Mkdir(p, 0o755)
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, makeEntry(filepath.Dir(p), filepath.Base(p)))
}

func (h *handler) fsRename(w http.ResponseWriter, r *http.Request) {
	var req struct{ From, To string }
	if err := readJSON(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	from, err1 := absPath(req.From)
	to, err2 := absPath(req.To)
	if err := errors.Join(err1, err2); err != nil {
		writeErr(w, err)
		return
	}
	if from == to {
		writeJSON(w, http.StatusOK, makeEntry(filepath.Dir(to), filepath.Base(to)))
		return
	}
	if err := moveOne(from, to); err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, makeEntry(filepath.Dir(to), filepath.Base(to)))
}

type batchReq struct {
	Paths []string
	Dest  string
}

func (h *handler) fsMove(w http.ResponseWriter, r *http.Request) {
	h.batch(w, r, func(src, dest string) error {
		dst := filepath.Join(dest, filepath.Base(src))
		if dst == src {
			return nil
		}
		if isWithin(dst, src) || leadsInto(dest, src) {
			return badCode("move_into_itself", "cannot move a folder into itself")
		}
		return moveOne(src, dst)
	})
}

func (h *handler) fsCopy(w http.ResponseWriter, r *http.Request) {
	h.batch(w, r, func(src, dest string) error {
		dst := uniquePath(dest, filepath.Base(src))
		if isWithin(dst, src) || leadsInto(dest, src) {
			return badCode("copy_into_itself", "cannot copy a folder into itself")
		}
		if err := copyTree(src, dst, false); err != nil {
			if !errors.Is(err, fs.ErrExist) {
				os.RemoveAll(dst) // half a copy looks like a whole one
			}
			return err
		}
		return nil
	})
}

// batch applies op to every path; it keeps going on errors and reports them.
func (h *handler) batch(w http.ResponseWriter, r *http.Request, op func(src, dest string) error) {
	var req batchReq
	if err := readJSON(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	dest := ""
	if req.Dest != "" {
		d, err := absPath(req.Dest)
		if err != nil {
			writeErr(w, err)
			return
		}
		dest = d
	}
	var errs []string
	var last error
	for _, p := range req.Paths {
		src, err := absPath(p)
		if err == nil {
			err = op(src, dest)
		}
		if err != nil {
			errs = append(errs, cleanErr(err))
			last = err
		}
	}
	if len(errs) > 0 {
		body := map[string]any{"error": strings.Join(errs, "\n"), "errors": errs}
		if len(errs) == 1 {
			// the page has its own words for these
			_, code, args := errCode(last)
			if code != "" {
				body["code"], body["args"] = code, args
			}
		}
		writeJSON(w, http.StatusMultiStatus, body)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func isWithin(p, dir string) bool {
	return p == dir || strings.HasPrefix(p, dir+string(filepath.Separator))
}

// leadsInto: dest is src or a folder in it, links followed.
func leadsInto(dest, src string) bool {
	st, err := os.Lstat(src)
	if err != nil || !st.IsDir() {
		return false
	}
	d, err1 := filepath.EvalSymlinks(dest)
	s, err2 := filepath.EvalSymlinks(src)
	return err1 == nil && err2 == nil && isWithin(d, s)
}

func stillMounted(mount string) error {
	return badCode("still_mounted", mount+" is still mounted: unmount it first", "path", mount)
}

// moveOne renames src to dst without ever overwriting dst, falling back to
// copy+delete across filesystems.
func moveOne(src, dst string) error {
	if _, err := os.Lstat(dst); err == nil {
		return &fs.PathError{Op: "move", Path: dst, Err: fs.ErrExist}
	}
	err := os.Rename(src, dst)
	var le *os.LinkError
	if errors.As(err, &le) && errors.Is(le.Err, syscall.EXDEV) {
		if m := sysmgr.MountUnder(src); m != "" {
			return stillMounted(m)
		}
		if err := copyTree(src, dst, true); err != nil {
			if !errors.Is(err, fs.ErrExist) { // someone else's, made meanwhile
				os.RemoveAll(dst)
			}
			return err
		}
		return os.RemoveAll(src)
	}
	return err
}

// copyTree copies src to dst. Whole: src is deleted next, so what can't be
// copied is an error, and as root the owners are kept.
func copyTree(src, dst string, whole bool) error {
	st, err := os.Lstat(src)
	if err != nil {
		return err
	}
	switch {
	case st.Mode()&fs.ModeSymlink != 0:
		target, err := os.Readlink(src)
		if err != nil {
			return err
		}
		if err := os.Symlink(target, dst); err != nil {
			return err
		}
		return keepOwner(dst, st, whole)
	case st.IsDir():
		if err := os.Mkdir(dst, st.Mode().Perm()|0o700); err != nil {
			return err
		}
		des, err := os.ReadDir(src)
		if err != nil {
			return err
		}
		for _, de := range des {
			if err := copyTree(filepath.Join(src, de.Name()), filepath.Join(dst, de.Name()), whole); err != nil {
				return err
			}
		}
		if err := keepOwner(dst, st, whole); err != nil {
			return err
		}
		_ = os.Chmod(dst, keptMode(st, whole))
		if whole {
			_ = os.Chtimes(dst, time.Now(), st.ModTime())
		}
		return nil
	case st.Mode().IsRegular():
		in, err := os.Open(src)
		if err != nil {
			return err
		}
		defer in.Close()
		out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, st.Mode().Perm())
		if err != nil {
			return err
		}
		if _, err := io.Copy(out, in); err != nil {
			out.Close()
			return err
		}
		if whole {
			if err := out.Sync(); err != nil {
				out.Close()
				return err
			}
		}
		if err := out.Close(); err != nil {
			return err
		}
		if err := keepOwner(dst, st, whole); err != nil {
			return err
		}
		if whole {
			_ = os.Chmod(dst, keptMode(st, true))
		}
		return os.Chtimes(dst, time.Now(), st.ModTime())
	default: // sockets, devices, fifos
		if whole {
			return badCode("cant_move_special", src+" can't be moved to another drive", "path", src)
		}
		return nil
	}
}

func keptMode(st fs.FileInfo, whole bool) fs.FileMode {
	if !whole || os.Geteuid() != 0 {
		// with setuid, a file of someone else would now run as this account
		return st.Mode().Perm()
	}
	return st.Mode() & (fs.ModePerm | fs.ModeSetuid | fs.ModeSetgid | fs.ModeSticky)
}

// viewable lists what the Preview app shows, by extension. The browser gets
// exactly this type (with nosniff), so a disguised file is never rendered
// as anything else; HTML and other active content are never served inline.
var viewable = map[string]string{
	".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
	".webp": "image/webp", ".bmp": "image/bmp", ".avif": "image/avif", ".svg": "image/svg+xml",
	".ico": "image/x-icon",
	".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".ogv": "video/ogg",
	".mov": "video/quicktime", ".mkv": "video/x-matroska",
	".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": "audio/ogg",
	".oga": "audio/ogg", ".opus": "audio/ogg", ".wav": "audio/wav", ".flac": "audio/flac",
	".pdf": "application/pdf",
}

// fsRaw serves a file for viewing (images, video, audio, PDF), with Range
// support for seeking. Everything but PDF is sandboxed; PDF is framed by
// the Preview window (same origin only).
func (h *handler) fsRaw(w http.ResponseWriter, r *http.Request) {
	p, err := absPath(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	ctype, ok := viewable[strings.ToLower(filepath.Ext(p))]
	if !ok {
		writeErr(w, httpError{status: http.StatusUnsupportedMediaType, msg: "this kind of file can't be previewed", code: "not_previewable"})
		return
	}
	f, err := os.Open(p)
	if err != nil {
		writeErr(w, err)
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		writeErr(w, err)
		return
	}
	if st.IsDir() {
		writeErr(w, badCode("is_directory", "is a directory"))
		return
	}
	hd := w.Header()
	hd.Set("Content-Type", ctype)
	hd.Set("Cache-Control", "private, no-cache")
	if ctype == "application/pdf" {
		hd.Set("Content-Security-Policy", "frame-ancestors 'self'")
		hd.Set("Content-Disposition", strings.Replace(attachment(filepath.Base(p)), "attachment", "inline", 1))
	} else {
		hd.Set("Content-Security-Policy", "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox")
	}
	http.ServeContent(w, r, "", st.ModTime(), f)
}

// realPath: where p really is, links followed. A path that doesn't exist yet
// (a file about to be written) is placed under its deepest existing folder.
// A link that leads nowhere is refused: writing through it would create its
// target, wherever that is.
func realPath(p string) (string, error) {
	rest := ""
	for cur := p; ; {
		if r, err := filepath.EvalSymlinks(cur); err == nil {
			return filepath.Join(r, rest), nil
		}
		if _, err := os.Lstat(cur); err == nil {
			return "", badCode("broken_link", cur+" is a link that leads nowhere", "path", cur)
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return "", badRequest("invalid path")
		}
		rest = filepath.Join(filepath.Base(cur), rest)
		cur = parent
	}
}

// fsRealPath: GET /api/fs/realpath?path= -> {"path": where it really is}.
// The app bridge uses it to keep an app inside the files and folders the
// user chose for it, even through links.
func (h *handler) fsRealPath(w http.ResponseWriter, r *http.Request) {
	p, err := absPath(r.URL.Query().Get("path"))
	if err != nil {
		writeErr(w, err)
		return
	}
	real, err := realPath(p)
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"path": real})
}
