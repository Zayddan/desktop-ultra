package worker

import (
	"archive/tar"
	"archive/zip"
	"compress/bzip2"
	"compress/gzip"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
)

var archiveSuffixes = []struct{ suffix, kind string }{
	{".tar.gz", "tgz"}, {".tgz", "tgz"},
	{".tar.bz2", "tbz"}, {".tbz2", "tbz"}, {".tbz", "tbz"},
	{".tar.xz", "tsys"}, {".txz", "tsys"}, {".tar.zst", "tsys"}, {".tzst", "tsys"},
	{".tar", "tar"}, {".zip", "zip"}, {".gz", "gz"},
}

// archiveKind returns how to extract name, and the name without its suffix.
func archiveKind(name string) (kind, base string) {
	lower := strings.ToLower(name)
	for _, s := range archiveSuffixes {
		if strings.HasSuffix(lower, s.suffix) && len(name) > len(s.suffix) {
			return s.kind, name[:len(name)-len(s.suffix)]
		}
	}
	return "", ""
}

func (h *handler) fsCompress(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Paths []string `json:"paths"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	if len(req.Paths) == 0 {
		writeErr(w, badCode("nothing_to_compress", "nothing to compress"))
		return
	}
	var srcs []string
	for _, p := range req.Paths {
		src, err := absPath(p)
		if err != nil {
			writeErr(w, err)
			return
		}
		if src == "/" {
			writeErr(w, badCode("compress_root", "refusing to compress /"))
			return
		}
		if _, err := os.Lstat(src); err != nil {
			writeErr(w, err)
			return
		}
		srcs = append(srcs, src)
	}
	dir := filepath.Dir(srcs[0])
	name := "Archive.zip"
	if len(srcs) == 1 {
		name = filepath.Base(srcs[0]) + ".zip"
	}
	dst, f, err := createUnique(dir, name)
	if err != nil {
		writeErr(w, err)
		return
	}
	zw := zip.NewWriter(f)
	skipped := 0
	for _, src := range srcs {
		var n int
		n, err = zipTree(zw, src, dst, true)
		skipped += n
		if err != nil {
			break
		}
	}
	if cerr := zw.Close(); err == nil {
		err = cerr
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		os.Remove(dst)
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		entry
		Skipped int `json:"skipped,omitempty"`
	}{makeEntry(dir, filepath.Base(dst)), skipped})
}

// zipTree adds root to zw under its name; a link chosen on purpose stands
// for what it leads to. It leaves out skip (the archive being written) and
// what a zip can't hold, and counts the items it couldn't read. Links inside
// are kept as links, or left out.
func zipTree(zw *zip.Writer, root, skip string, links bool) (skipped int, err error) {
	name := filepath.Base(root)
	if root, err = filepath.EvalSymlinks(root); err != nil {
		return 0, err
	}
	err = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			if p == root {
				return err
			}
			skipped++ // an unreadable item inside: keep the rest
			return nil
		}
		if p == skip {
			return nil
		}
		info, err := d.Info()
		if err != nil {
			skipped++
			return nil
		}
		link := info.Mode()&fs.ModeSymlink != 0
		if !d.IsDir() && !info.Mode().IsRegular() && !(link && links) {
			return nil
		}
		hdr, err := zip.FileInfoHeader(info)
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(root, p)
		hdr.Name = filepath.ToSlash(filepath.Join(name, rel))
		if d.IsDir() {
			hdr.Name += "/"
			_, err = zw.CreateHeader(hdr)
			return err
		}
		if link {
			target, err := os.Readlink(p)
			if err != nil {
				skipped++
				return nil
			}
			out, err := zw.CreateHeader(hdr)
			if err == nil {
				_, err = io.WriteString(out, target)
			}
			return err
		}
		hdr.Method = zip.Deflate
		in, err := os.Open(p)
		if err != nil {
			skipped++
			return nil
		}
		defer in.Close()
		out, err := zw.CreateHeader(hdr)
		if err != nil {
			return err
		}
		_, err = io.Copy(out, in)
		return err
	})
	return skipped, err
}

func (h *handler) fsExtract(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path string `json:"path"`
	}
	if err := readJSON(r, &req); err != nil {
		writeErr(w, err)
		return
	}
	src, err := absPath(req.Path)
	if err != nil {
		writeErr(w, err)
		return
	}
	kind, base := archiveKind(filepath.Base(src))
	if kind == "" {
		writeErr(w, badCode("not_archive", "not an archive Files can open"))
		return
	}
	dir := filepath.Dir(src)
	// a hidden work folder next to the archive: the result is renamed into
	// place, so nothing half-extracted is ever visible
	tmp, err := os.MkdirTemp(dir, "."+base+".extracting-")
	if err != nil {
		writeErr(w, err)
		return
	}
	defer os.RemoveAll(tmp)
	if kind == "gz" {
		err = gunzipTo(src, filepath.Join(tmp, base))
	} else {
		err = extractInto(kind, src, tmp)
	}
	if err != nil {
		msg := strings.ReplaceAll(cleanErr(err), tmp+string(filepath.Separator), "")
		writeErr(w, badCode("extract_failed", fmt.Sprintf("can't extract %s: %s", filepath.Base(src), msg), "name", filepath.Base(src), "detail", msg))
		return
	}
	des, err := os.ReadDir(tmp)
	if err != nil {
		writeErr(w, err)
		return
	}
	var dst string
	switch len(des) {
	case 0:
		writeErr(w, badCode("archive_empty", "the archive is empty"))
		return
	case 1:
		dst = uniqueName(dir, des[0].Name(), des[0].IsDir())
		err = os.Rename(filepath.Join(tmp, des[0].Name()), dst)
	default:
		dst = uniqueName(dir, base, true)
		if err = os.Rename(tmp, dst); err == nil {
			err = os.Chmod(dst, 0o755)
		}
	}
	if err != nil {
		writeErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, makeEntry(dir, filepath.Base(dst)))
}

// uniqueName is dir/name, or "name (2)"... if it exists; a folder has no
// extension to keep last.
func uniqueName(dir, name string, folder bool) string {
	if !folder {
		return uniquePath(dir, name)
	}
	for i := 1; ; i++ {
		p := filepath.Join(dir, name)
		if i > 1 {
			p = fmt.Sprintf("%s (%d)", p, i)
		}
		if _, err := os.Lstat(p); errors.Is(err, fs.ErrNotExist) {
			return p
		}
	}
}

func gunzipTo(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	zr, err := gzip.NewReader(in)
	if err != nil {
		return err
	}
	out, err := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, zr); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// safeRel turns an archive member's name into a path inside the target, or
// fails for one that would land outside it.
func safeRel(name string) (string, error) {
	clean := strings.TrimLeft(path.Clean(strings.ReplaceAll(name, "\\", "/")), "/")
	if clean == "" || clean == "." {
		return "", nil
	}
	if clean == ".." || strings.HasPrefix(clean, "../") {
		return "", fmt.Errorf("%q would land outside the folder", name)
	}
	return filepath.FromSlash(clean), nil
}

type link struct{ path, target string }

func extractInto(kind, src, dst string) error {
	if kind == "tsys" {
		// xz and zstd aren't in Go's standard library; GNU tar refuses
		// members outside the target by itself
		out, err := exec.Command("tar", "-x", "-f", src, "-C", dst, "--no-same-owner").CombinedOutput()
		if err != nil {
			if msg := strings.TrimSpace(string(out)); msg != "" {
				return errors.New(msg)
			}
			return err
		}
		return nil
	}
	f, err := os.Open(src)
	if err != nil {
		return err
	}
	defer f.Close()
	// symbolic links come last, so that no file is ever written through one
	var links []link
	if kind == "zip" {
		st, err := f.Stat()
		if err != nil {
			return err
		}
		zr, err := zip.NewReader(f, st.Size())
		if err != nil {
			return err
		}
		for _, m := range zr.File {
			rel, err := safeRel(m.Name)
			if err != nil {
				return err
			}
			if rel == "" {
				continue
			}
			p := filepath.Join(dst, rel)
			mode := m.Mode()
			switch {
			case mode.IsDir():
				err = os.MkdirAll(p, 0o755)
			case mode&fs.ModeSymlink != 0:
				rc, oerr := m.Open()
				if oerr != nil {
					return oerr
				}
				target, rerr := io.ReadAll(io.LimitReader(rc, 4096))
				rc.Close()
				if rerr != nil {
					return rerr
				}
				links = append(links, link{p, string(target)})
			case mode.IsRegular():
				rc, oerr := m.Open()
				if oerr != nil {
					return oerr
				}
				err = writeMember(p, rc, mode.Perm())
				rc.Close()
			}
			if err != nil {
				return err
			}
		}
	} else {
		var rd io.Reader = f
		switch kind {
		case "tgz":
			zr, err := gzip.NewReader(f)
			if err != nil {
				return err
			}
			rd = zr
		case "tbz":
			rd = bzip2.NewReader(f)
		}
		tr := tar.NewReader(rd)
		for {
			hdr, err := tr.Next()
			if err == io.EOF {
				break
			}
			if err != nil {
				return err
			}
			rel, err := safeRel(hdr.Name)
			if err != nil {
				return err
			}
			if rel == "" {
				continue
			}
			p := filepath.Join(dst, rel)
			switch hdr.Typeflag {
			case tar.TypeDir:
				err = os.MkdirAll(p, 0o755)
			case tar.TypeReg, tar.TypeRegA:
				err = writeMember(p, tr, fs.FileMode(hdr.Mode).Perm())
			case tar.TypeSymlink:
				links = append(links, link{p, hdr.Linkname})
			case tar.TypeLink:
				var target string
				if target, err = safeRel(hdr.Linkname); err == nil {
					if err = os.MkdirAll(filepath.Dir(p), 0o755); err == nil {
						err = os.Link(filepath.Join(dst, target), p)
					}
				}
			}
			if err != nil {
				return err
			}
		}
	}
	for _, l := range links {
		if err := os.MkdirAll(filepath.Dir(l.path), 0o755); err != nil {
			return err
		}
		if err := os.Symlink(l.target, l.path); err != nil && !errors.Is(err, fs.ErrExist) {
			return err
		}
	}
	return nil
}

func writeMember(p string, r io.Reader, perm fs.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	out, err := os.OpenFile(p, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, perm|0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, r); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}
