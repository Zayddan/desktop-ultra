// Package apps reads, validates and installs Desktop Ultra apps.
//
// An app is a folder with a manifest.json, a web interface shown in an
// isolated (sandboxed) frame, and optionally a backend program run as the
// user. Apps live in SystemDir (installed by an administrator, for
// everyone) or in the user's UserDir (for that user only; it overrides a
// system app with the same id). See docs/apps.md.
package apps

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"

	"desktop-ultra/internal/selfupdate"
)

var Version = "dev"

const SystemDir = "/usr/local/share/desktop-ultra/apps"

func UserDir(home string) string { return filepath.Join(home, ".local/share/desktop-ultra/apps") }

func DataDir(home, id string) string {
	return filepath.Join(home, ".local/share/desktop-ultra/app-data", id)
}

const (
	MaxSize  = 200 << 20
	MaxFiles = 5000
)

var (
	idRE      = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*){1,5}$`)
	versionRE = regexp.MustCompile(`^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$`)
	extRE     = regexp.MustCompile(`^[a-z0-9][a-z0-9+_-]{0,15}$`)
)

// Permissions an app may ask for. Its frame can do nothing else.
var Permissions = map[string]string{
	"fs.read":   "Read your files",
	"fs.write":  "Change and create your files",
	"open":      "Open files in other apps",
	"notify":    "Show notifications",
	"dialog":    "Ask you questions in dialogs",
	"clipboard": "Copy text to the clipboard",
	"network":   "Connect to sites on the internet",
	"backend":   "Run its own program on this server, kept to its own data",
	"account":   "Use your whole account on this server, as you do in a terminal",
}

// ValidID reports whether id is an app id (reverse domain: com.example.notes).
func ValidID(id string) bool { return len(id) <= 100 && idRE.MatchString(id) }

type Manifest struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Version     string   `json:"version"`
	Requires    string   `json:"requires,omitempty"` // oldest Desktop Ultra it runs on
	Description string   `json:"description,omitempty"`
	Author      string   `json:"author,omitempty"`
	Homepage    string   `json:"homepage,omitempty"`
	License     string   `json:"license,omitempty"`
	Icon        string   `json:"icon,omitempty"` // SVG or PNG in the app folder
	App         *App     `json:"app,omitempty"`
	Backend     *Backend `json:"backend,omitempty"`
	Permissions []string `json:"permissions,omitempty"`
	Opens       []Opener `json:"opens,omitempty"`
	Widgets     []Widget `json:"widgets,omitempty"`
	// Translations: the texts above in other languages, by language code
	// ("fr", "pt-BR"). The app's own texts are in its locales/ folder.
	Translations map[string]Translation `json:"translations,omitempty"`
}

type Translation struct {
	Name        string                `json:"name,omitempty"`
	Description string                `json:"description,omitempty"`
	Widgets     map[string]WidgetText `json:"widgets,omitempty"` // by widget id
}

type WidgetText struct {
	Name        string `json:"name,omitempty"`
	Description string `json:"description,omitempty"`
}

var langRE = regexp.MustCompile(`^[a-z]{2,3}(-[A-Z]{2})?$`)

// Widget is a small live view the user can put on the desktop. It runs in
// its own sandboxed frame, with the app's permissions.
type Widget struct {
	ID          string   `json:"id"` // unique in the app: lowercase letters, digits, "-"
	Name        string   `json:"name"`
	Description string   `json:"description,omitempty"`
	Entry       string   `json:"entry"`           // HTML page in the app folder
	Sizes       []string `json:"sizes,omitempty"` // small, medium, large (default small and medium)
}

// WidgetSizes are the sizes a widget can be shown at.
var WidgetSizes = []string{"small", "medium", "large"}

var widgetIDRE = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,39}$`)

type App struct {
	Entry  string `json:"entry"` // HTML page in the app folder
	Width  int    `json:"width,omitempty"`
	Height int    `json:"height,omitempty"`
	// Dock: shown in the Dock (default true)
	Dock *bool `json:"dock,omitempty"`
}

// Backend is a program started on demand, as the user, listening on the
// Unix socket given in $DU_APP_SOCKET (HTTP).
type Backend struct {
	Command []string `json:"command"`
}

// Opener adds "Open With <app>" for these files to context menus.
type Opener struct {
	Extensions []string `json:"extensions,omitempty"` // without the dot; empty: any file
	Folders    bool     `json:"folders,omitempty"`    // folders instead of files
	Label      string   `json:"label,omitempty"`      // default "Open With <name>"
}

func relFile(dir, p, what string) error {
	if p == "" || strings.HasPrefix(p, "/") || path.Clean(p) != p || strings.HasPrefix(p, "../") || p == ".." {
		return fmt.Errorf("%s: use a relative path inside the app folder", what)
	}
	st, err := os.Lstat(filepath.Join(dir, filepath.FromSlash(p)))
	if err != nil || !st.Mode().IsRegular() {
		return fmt.Errorf("%s: %s not found", what, p)
	}
	return nil
}

// FullAccount: the app's program runs with the user's rights, not in the
// sandbox. Apps written for a server older than accountSince expect it.
func (m *Manifest) FullAccount() bool {
	if m.Backend == nil {
		return false
	}
	return slices.Contains(m.Permissions, "account") || m.Requires == "" || selfupdate.Newer(accountSince, m.Requires)
}

func (m *Manifest) Validate(dir string) error {
	if !ValidID(m.ID) {
		return errors.New("id: use a reverse domain name in lowercase, like com.example.notes")
	}
	if n := len(strings.TrimSpace(m.Name)); n == 0 || n > 60 {
		return errors.New("name: 1 to 60 characters")
	}
	if !versionRE.MatchString(m.Version) {
		return errors.New("version: use semantic versioning, like 1.0.0")
	}
	if m.Requires != "" && !versionRE.MatchString(m.Requires) {
		return errors.New("requires: the oldest Desktop Ultra version the app runs on, like 0.2.0")
	}
	if len(m.Description) > 300 || len(m.Author) > 100 || len(m.License) > 60 {
		return errors.New("description, author or license too long")
	}
	if m.Homepage != "" && !strings.HasPrefix(m.Homepage, "https://") {
		return errors.New("homepage: an https:// address")
	}
	if m.Icon != "" {
		if err := relFile(dir, m.Icon, "icon"); err != nil {
			return err
		}
		if e := strings.ToLower(path.Ext(m.Icon)); e != ".svg" && e != ".png" {
			return errors.New("icon: SVG or PNG")
		}
	}
	if m.App == nil && m.Backend != nil {
		return errors.New("a backend needs an app (its interface)")
	}
	if m.App == nil {
		return errors.New("app: the app has no window")
	}
	if err := relFile(dir, m.App.Entry, "app.entry"); err != nil {
		return err
	}
	if m.App.Width < 0 || m.App.Width > 4000 || m.App.Height < 0 || m.App.Height > 4000 {
		return errors.New("app: invalid size")
	}
	seen := map[string]bool{}
	for _, p := range m.Permissions {
		if _, ok := Permissions[p]; !ok {
			return fmt.Errorf("permissions: unknown %q", p)
		}
		seen[p] = true
	}
	if m.Backend != nil {
		if len(m.Backend.Command) == 0 || len(m.Backend.Command) > 32 {
			return errors.New("backend.command: the program and its arguments")
		}
		c := m.Backend.Command[0]
		if strings.Contains(c, "/") {
			if err := relFile(dir, strings.TrimPrefix(c, "./"), "backend.command"); err != nil {
				return err
			}
		} else if _, err := exec.LookPath(c); err != nil {
			return fmt.Errorf("backend.command: %s is not installed on this server", c)
		}
		if !seen["backend"] {
			m.Permissions = append(m.Permissions, "backend")
		}
	} else if seen["account"] {
		return errors.New("permissions: \"account\" is for an app's program (backend)")
	}
	if len(m.Opens) > 20 {
		return errors.New("opens: at most 20 entries")
	}
	for i, o := range m.Opens {
		for j, e := range o.Extensions {
			e = strings.ToLower(strings.TrimPrefix(e, "."))
			if !extRE.MatchString(e) {
				return fmt.Errorf("opens: invalid extension %q", e)
			}
			m.Opens[i].Extensions[j] = e
		}
		if len(o.Label) > 60 {
			return errors.New("opens: label too long")
		}
	}
	if len(m.Widgets) > 8 {
		return errors.New("widgets: at most 8")
	}
	ids := map[string]bool{}
	for i := range m.Widgets {
		w := &m.Widgets[i]
		if !widgetIDRE.MatchString(w.ID) || ids[w.ID] {
			return fmt.Errorf("widgets: invalid or repeated id %q", w.ID)
		}
		ids[w.ID] = true
		if n := len(strings.TrimSpace(w.Name)); n == 0 || n > 40 || len(w.Description) > 200 {
			return fmt.Errorf("widgets.%s: name of 1 to 40 characters, description up to 200", w.ID)
		}
		if err := relFile(dir, w.Entry, "widgets."+w.ID+".entry"); err != nil {
			return err
		}
		if len(w.Sizes) == 0 {
			w.Sizes = []string{"small", "medium"}
		}
		for _, sz := range w.Sizes {
			if !slices.Contains(WidgetSizes, sz) {
				return fmt.Errorf("widgets.%s: unknown size %q (small, medium or large)", w.ID, sz)
			}
		}
	}
	if len(m.Translations) > 50 {
		return errors.New("translations: at most 50 languages")
	}
	for lang, tr := range m.Translations {
		if !langRE.MatchString(lang) {
			return fmt.Errorf("translations: %q is not a language code (like fr or pt-BR)", lang)
		}
		if len(strings.TrimSpace(tr.Name)) > 60 || len(tr.Description) > 300 {
			return fmt.Errorf("translations.%s: name up to 60 characters, description up to 300", lang)
		}
		for id, w := range tr.Widgets {
			if !ids[id] {
				return fmt.Errorf("translations.%s.widgets: no widget %q", lang, id)
			}
			if len(strings.TrimSpace(w.Name)) > 40 || len(w.Description) > 200 {
				return fmt.Errorf("translations.%s.widgets.%s: name up to 40 characters, description up to 200", lang, id)
			}
		}
	}
	sort.Strings(m.Permissions)
	return nil
}

// development builds run everything
func TooOld(requires string) bool {
	return requires != "" && !selfupdate.IsDev(Version) && versionRE.MatchString(requires) && selfupdate.Newer(requires, Version)
}

func Load(dir string) (*Manifest, error) {
	f, err := os.Open(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return nil, errors.New("no manifest.json")
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, 64<<10))
	if err != nil {
		return nil, err
	}
	// before the strict decoding: a newer app's unknown fields would hide why
	var req struct{ Requires string }
	if json.Unmarshal(data, &req) == nil && TooOld(req.Requires) {
		return nil, fmt.Errorf("this app needs Desktop Ultra %s or later; this server runs %s", req.Requires, Version)
	}
	var m Manifest
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&m); err != nil {
		return nil, fmt.Errorf("manifest.json: %v", err)
	}
	if err := m.Validate(dir); err != nil {
		return nil, fmt.Errorf("manifest.json: %v", err)
	}
	return &m, nil
}

type Installed struct {
	*Manifest
	Scope string `json:"scope"` // "system" or "user"
	Dir   string `json:"-"`
	// Overrides: a user app hiding the system one with the same id
	Overrides bool `json:"overrides,omitempty"`
}

type Broken struct {
	Folder string `json:"folder"`
	Scope  string `json:"scope"`
	Error  string `json:"error"`
}

func scan(dir, scope string) (ok []Installed, bad []Broken) {
	ents, _ := os.ReadDir(dir)
	for _, e := range ents {
		if !e.IsDir() || strings.HasPrefix(e.Name(), ".") {
			continue
		}
		p := filepath.Join(dir, e.Name())
		m, err := Load(p)
		switch {
		case err != nil:
			bad = append(bad, Broken{e.Name(), scope, err.Error()})
		case m.ID != e.Name():
			bad = append(bad, Broken{e.Name(), scope, "the folder must be named after the app id (" + m.ID + ")"})
		default:
			ok = append(ok, Installed{Manifest: m, Scope: scope, Dir: p})
		}
	}
	return
}

func List(home string) ([]Installed, []Broken) {
	sys, bad1 := scan(SystemDir, "system")
	usr, bad2 := scan(UserDir(home), "user")
	byID := map[string]Installed{}
	for _, p := range sys {
		byID[p.ID] = p
	}
	for _, p := range usr {
		if _, ok := byID[p.ID]; ok {
			p.Overrides = true
		}
		byID[p.ID] = p
	}
	out := make([]Installed, 0, len(byID))
	for _, p := range byID {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return strings.ToLower(out[i].Name) < strings.ToLower(out[j].Name) })
	return out, append(bad1, bad2...)
}

// Find returns the app id as the user sees it.
func Find(home, id string) (Installed, bool) {
	if !ValidID(id) {
		return Installed{}, false
	}
	for _, d := range []struct{ dir, scope string }{{UserDir(home), "user"}, {SystemDir, "system"}} {
		p := filepath.Join(d.dir, id)
		if m, err := Load(p); err == nil && m.ID == id {
			return Installed{Manifest: m, Scope: d.scope, Dir: p}, true
		}
	}
	return Installed{}, false
}

// ExtractTarGz unpacks a .tar.gz into dest, refusing anything that could
// escape it (absolute paths, "..", links, devices).
func ExtractTarGz(r io.Reader, dest string) error {
	gz, err := gzip.NewReader(r)
	if err != nil {
		return errors.New("not a .tar.gz archive")
	}
	tr := tar.NewReader(gz)
	var total int64
	files := 0
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return fmt.Errorf("archive: %v", err)
		}
		name := path.Clean(strings.TrimPrefix(h.Name, "./"))
		if name == "." || name == "pax_global_header" {
			continue
		}
		if strings.HasPrefix(name, "/") || name == ".." || strings.HasPrefix(name, "../") {
			return fmt.Errorf("archive: unsafe path %q", h.Name)
		}
		target := filepath.Join(dest, filepath.FromSlash(name))
		switch h.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
			if files++; files > MaxFiles {
				return errors.New("archive: too many files")
			}
			if total += h.Size; total > MaxSize {
				return errors.New("archive: too big")
			}
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			mode := os.FileMode(0o644)
			if h.Mode&0o111 != 0 {
				mode = 0o755
			}
			f, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
			if err != nil {
				return err
			}
			_, err = io.Copy(f, io.LimitReader(tr, h.Size))
			if cerr := f.Close(); err == nil {
				err = cerr
			}
			if err != nil {
				return err
			}
		case tar.TypeXGlobalHeader:
		default:
			return fmt.Errorf("archive: %s is a link or special file (not allowed)", h.Name)
		}
	}
}

// Root finds the app inside an unpacked folder: the folder itself, or
// its only subfolder (archives made from a parent folder, GitHub tarballs).
func Root(dir string) string {
	if _, err := os.Stat(filepath.Join(dir, "manifest.json")); err == nil {
		return dir
	}
	ents, _ := os.ReadDir(dir)
	if len(ents) == 1 && ents[0].IsDir() {
		return Root(filepath.Join(dir, ents[0].Name()))
	}
	return dir
}

// CopyTree copies an app folder: regular files and folders only, with
// normalized permissions (owner of the new files: the caller).
func CopyTree(src, dst string) error {
	files := 0
	var total int64
	return filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(src, p)
		target := filepath.Join(dst, rel)
		info, err := os.Lstat(p)
		if err != nil {
			return err
		}
		switch {
		case info.IsDir():
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
			return os.Chmod(target, 0o755) // umask
		case info.Mode().IsRegular():
			if files++; files > MaxFiles {
				return errors.New("too many files")
			}
			if total += info.Size(); total > MaxSize {
				return errors.New("too big")
			}
			mode := os.FileMode(0o644)
			if info.Mode()&0o111 != 0 {
				mode = 0o755
			}
			in, err := os.Open(p)
			if err != nil {
				return err
			}
			defer in.Close()
			out, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
			if err != nil {
				return err
			}
			_, err = io.Copy(out, in)
			if cerr := out.Close(); err == nil {
				err = cerr
			}
			if err == nil {
				err = os.Chmod(target, mode) // umask
			}
			return err
		default:
			return fmt.Errorf("%s is a link or special file (not allowed in an app)", rel)
		}
	})
}

// Install copies the app in src to dir/<id>, replacing an older copy.
func Install(src, dir, id string) error {
	if !ValidID(id) {
		return errors.New("invalid app id")
	}
	m, err := Load(src)
	if err != nil {
		return err
	}
	if m.ID != id {
		return errors.New("app id mismatch")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	final := filepath.Join(dir, id)
	// hidden while in progress (List skips dot folders)
	tmp := filepath.Join(dir, "."+id+".installing")
	old := filepath.Join(dir, "."+id+".old")
	os.RemoveAll(tmp)
	os.RemoveAll(old)
	if err := CopyTree(src, tmp); err != nil {
		os.RemoveAll(tmp)
		return err
	}
	if _, err := os.Stat(final); err == nil {
		if err := os.Rename(final, old); err != nil {
			os.RemoveAll(tmp)
			return err
		}
	}
	if err := os.Rename(tmp, final); err != nil {
		os.Rename(old, final)
		return err
	}
	os.RemoveAll(old)
	return nil
}

func Remove(dir, id string) error {
	if !ValidID(id) {
		return errors.New("invalid app id")
	}
	p := filepath.Join(dir, id)
	if _, err := os.Stat(p); err != nil {
		return fmt.Errorf("%s is not installed there", id)
	}
	return os.RemoveAll(p)
}
