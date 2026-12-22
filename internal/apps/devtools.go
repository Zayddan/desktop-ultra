package apps

import (
	"archive/tar"
	"compress/gzip"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"desktop-ultra/internal/selfupdate"
)

// Tools for app developers: desktop-ultra app new | check | pack.

func CLI(args []string) int {
	usage := func() int {
		fmt.Fprint(os.Stderr, `Tools for Desktop Ultra app developers.

  desktop-ultra app new <id> [-name "My App"] [-backend] [-dir DIR]
      create a working app to start from (id: reverse domain, e.g. com.example.notes)
  desktop-ultra app check <folder>
      validate an app folder (manifest, files, permissions)
  desktop-ultra app pack <folder> [-out DIR]
      make <id>-<version>.tar.gz, print its sha256 and its catalog entry

Try an app without packing it: Apps > Install From… > A folder on this
server. Guide: docs/apps.md
`)
		return 2
	}
	if len(args) == 0 {
		return usage()
	}
	switch args[0] {
	case "new":
		fl := flag.NewFlagSet("new", flag.ContinueOnError)
		name := fl.String("name", "", "display name")
		backend := fl.Bool("backend", false, "include a backend program (Python 3)")
		dir := fl.String("dir", "", "where to create it (default: ./<id>)")
		id, rest := firstArg(args[1:])
		if fl.Parse(rest) != nil || id == "" {
			return usage()
		}
		if *dir == "" {
			*dir = id
		}
		if err := Scaffold(*dir, id, *name, *backend); err != nil {
			fmt.Fprintln(os.Stderr, "error:", err)
			return 1
		}
		fmt.Printf("Created %s\n  edit %s/index.html, then install it from Apps > Install From… (\"A folder on this server\")\n", *dir, *dir)
		return 0
	case "check":
		if len(args) != 2 {
			return usage()
		}
		m, err := Load(args[1])
		if err != nil {
			fmt.Fprintln(os.Stderr, "✗", err)
			return 1
		}
		fmt.Printf("✓ %s %s (%s)\n", m.Name, m.Version, m.ID)
		for _, p := range m.Permissions {
			fmt.Printf("  permission %-10s %s\n", p, Permissions[p])
		}
		for _, w := range RequiresWarnings(args[1], m.Requires) {
			fmt.Println("  !", w)
		}
		return 0
	case "pack":
		fl := flag.NewFlagSet("pack", flag.ContinueOnError)
		out := fl.String("out", ".", "output folder")
		dir, rest := firstArg(args[1:])
		if fl.Parse(rest) != nil || dir == "" {
			return usage()
		}
		file, sum, entry, err := Pack(dir, *out)
		if err != nil {
			fmt.Fprintln(os.Stderr, "error:", err)
			return 1
		}
		// the community catalog packs the archive from the tag, so its entry has no download
		download := entry.Download
		entry.Download, entry.SHA256 = "", ""
		b, _ := json.MarshalIndent(entry, "", "  ")
		fmt.Printf("✓ %s\n  sha256 %s\n\nCatalog entry, to add as apps/%s.json (check source, icon and maintainers: OWNER/REPO come from the manifest's homepage):\n%s\n", file, sum, entry.ID, b)
		fmt.Printf("\nTo host the archive yourself, attach it to the release and add:\n  \"download\": %q,\n  \"sha256\": %q\n", download, sum)
		return 0
	}
	return usage()
}

// firstArg lets the positional argument come before the flags.
func firstArg(args []string) (string, []string) {
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		return args[0], args[1:]
	}
	return "", args
}

type CatalogEntry struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	Version     string   `json:"version"`
	Requires    string   `json:"requires,omitempty"`
	Description string   `json:"description,omitempty"`
	Author      string   `json:"author,omitempty"`
	Homepage    string   `json:"homepage,omitempty"`
	License     string   `json:"license,omitempty"`
	Icon        string   `json:"icon,omitempty"` // https URL
	Permissions []string `json:"permissions,omitempty"`
	Source      *Source  `json:"source,omitempty"`
	Maintainers []string `json:"maintainers,omitempty"`
	Download    string   `json:"download,omitempty"`
	SHA256      string   `json:"sha256,omitempty"`
	// Translations: name and description in other languages, for Discover
	Translations map[string]CatalogText `json:"translations,omitempty"`
}

type CatalogText struct {
	Name        string `json:"name,omitempty"`
	Description string `json:"description,omitempty"`
}

// Source is where the catalog's CI finds the code the archive was packed
// from, to check that the two match.
type Source struct {
	Repo string `json:"repo"`
	Tag  string `json:"tag"`
	Path string `json:"path,omitempty"`
}

// Pack validates dir and writes <out>/<id>-<version>.tar.gz (files sorted,
// fixed dates: the same folder always gives the same archive).
func Pack(dir, out string) (string, string, CatalogEntry, error) {
	m, err := Load(dir)
	if err != nil {
		return "", "", CatalogEntry{}, err
	}
	var files []string
	err = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(dir, p)
		if rel == "." {
			return nil
		}
		base := d.Name()
		if strings.HasPrefix(base, ".") || strings.HasSuffix(base, ".tar.gz") || base == "node_modules" || base == "__pycache__" {
			if d.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if !d.IsDir() && !d.Type().IsRegular() {
			return fmt.Errorf("%s is a link or special file (not allowed in an app)", rel)
		}
		files = append(files, rel)
		return nil
	})
	if err != nil {
		return "", "", CatalogEntry{}, err
	}
	sort.Strings(files)
	if err := os.MkdirAll(out, 0o755); err != nil {
		return "", "", CatalogEntry{}, err
	}
	name := filepath.Join(out, m.ID+"-"+m.Version+".tar.gz")
	f, err := os.Create(name)
	if err != nil {
		return "", "", CatalogEntry{}, err
	}
	h := sha256.New()
	gz := gzip.NewWriter(io.MultiWriter(f, h))
	tw := tar.NewWriter(gz)
	epoch := time.Unix(0, 0)
	prefix := m.ID + "/"
	for _, rel := range files {
		p := filepath.Join(dir, rel)
		st, err := os.Stat(p)
		if err != nil {
			return "", "", CatalogEntry{}, err
		}
		hdr := &tar.Header{Name: prefix + filepath.ToSlash(rel), ModTime: epoch, Format: tar.FormatPAX}
		if st.IsDir() {
			hdr.Typeflag, hdr.Mode, hdr.Name = tar.TypeDir, 0o755, hdr.Name+"/"
			if err := tw.WriteHeader(hdr); err != nil {
				return "", "", CatalogEntry{}, err
			}
			continue
		}
		hdr.Typeflag, hdr.Size, hdr.Mode = tar.TypeReg, st.Size(), 0o644
		if st.Mode()&0o111 != 0 || isScript(p) {
			hdr.Mode = 0o755
		}
		if err := tw.WriteHeader(hdr); err != nil {
			return "", "", CatalogEntry{}, err
		}
		in, err := os.Open(p)
		if err != nil {
			return "", "", CatalogEntry{}, err
		}
		_, err = io.Copy(tw, in)
		in.Close()
		if err != nil {
			return "", "", CatalogEntry{}, err
		}
	}
	if err := tw.Close(); err != nil {
		return "", "", CatalogEntry{}, err
	}
	if err := gz.Close(); err != nil {
		return "", "", CatalogEntry{}, err
	}
	if err := f.Close(); err != nil {
		return "", "", CatalogEntry{}, err
	}
	sum := hex.EncodeToString(h.Sum(nil))
	owner, repo := "OWNER", "REPO"
	if mt := githubRE.FindStringSubmatch(m.Homepage); mt != nil {
		owner, repo = mt[1], mt[2]
	}
	tag := "v" + m.Version
	sub := repoSubdir(dir)
	icon := ""
	if m.Icon != "" && owner != "OWNER" {
		icon = "https://raw.githubusercontent.com/" + owner + "/" + repo + "/" + tag + "/" + path.Join(sub, m.Icon)
	}
	e := CatalogEntry{
		ID: m.ID, Name: m.Name, Version: m.Version, Requires: m.Requires, Description: m.Description, Author: m.Author,
		Homepage: m.Homepage, License: m.License, Icon: icon, Permissions: m.Permissions,
		Source:      &Source{Repo: "https://github.com/" + owner + "/" + repo, Tag: tag, Path: sub},
		Maintainers: []string{owner},
		Download:    "https://github.com/" + owner + "/" + repo + "/releases/download/" + tag + "/" + filepath.Base(name),
		SHA256:      sum,
	}
	for lang, tr := range m.Translations {
		if tr.Name == "" && tr.Description == "" {
			continue
		}
		if e.Translations == nil {
			e.Translations = map[string]CatalogText{}
		}
		e.Translations[lang] = CatalogText{Name: tr.Name, Description: tr.Description}
	}
	return name, sum, e, nil
}

var githubRE = regexp.MustCompile(`^https://github\.com/([A-Za-z0-9-]+)/([A-Za-z0-9._-]+?)(?:\.git)?/?$`)

// repoSubdir: dir relative to its git repository ("" at the top or outside one).
func repoSubdir(dir string) string {
	abs, err := filepath.Abs(dir)
	if err != nil {
		return ""
	}
	for d := abs; ; d = filepath.Dir(d) {
		if _, err := os.Stat(filepath.Join(d, ".git")); err == nil {
			rel, _ := filepath.Rel(d, abs)
			if rel == "." {
				return ""
			}
			return filepath.ToSlash(rel)
		}
		if filepath.Dir(d) == d {
			return ""
		}
	}
}

// isScript: files starting with #! are executable (packing from Windows
// loses the exec bit).
func isScript(p string) bool {
	f, err := os.Open(p)
	if err != nil {
		return false
	}
	defer f.Close()
	var b [2]byte
	n, _ := f.Read(b[:])
	return n == 2 && string(b[:]) == "#!"
}

func Scaffold(dir, id, name string, backend bool) error {
	if !ValidID(id) {
		return errors.New("id: use a reverse domain name in lowercase, like com.example.notes")
	}
	if name == "" {
		parts := strings.Split(id, ".")
		name = strings.ToUpper(parts[len(parts)-1][:1]) + parts[len(parts)-1][1:]
	}
	if _, err := os.Stat(dir); err == nil {
		return fmt.Errorf("%s already exists", dir)
	}
	m := Manifest{
		ID: id, Name: name, Version: "0.1.0", Requires: scaffoldRequires(),
		Description: "What " + name + " does, in one sentence.",
		Author:      "Your Name", License: "MIT", Icon: "icon.svg",
		App:         &App{Entry: "index.html", Width: 720, Height: 520},
		Permissions: []string{"notify", "fs.read"},
		Opens:       []Opener{{Extensions: []string{"txt", "md"}}},
		Widgets: []Widget{{
			ID: "status", Name: name, Description: "A widget for the desktop.",
			Entry: "widget.html", Sizes: []string{"small", "medium"},
		}},
	}
	if backend {
		m.Backend = &Backend{Command: []string{"python3", "backend.py"}}
		m.Permissions = append(m.Permissions, "backend")
	}
	files := map[string]string{
		"index.html":  scaffoldHTML(backend),
		"widget.html": scaffoldWidget,
		"icon.svg":    scaffoldIcon,
		"README.md":   "# " + name + "\n\nAn app for Desktop Ultra. Guide: https://github.com/Zayddan/desktop-ultra/blob/main/docs/apps.md\n",
	}
	if backend {
		files["backend.py"] = scaffoldBackend
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(m, "", "  ")
	files["manifest.json"] = string(b) + "\n"
	for n, c := range files {
		mode := os.FileMode(0o644)
		if strings.HasSuffix(n, ".py") {
			mode = 0o755
		}
		if err := os.WriteFile(filepath.Join(dir, n), []byte(c), mode); err != nil {
			return err
		}
	}
	return nil
}

// a widget: a transparent page in a rounded card drawn by the desktop
const scaffoldWidget = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <script src="du-app.js"></script>
  <style>
    :root { color-scheme: light; --text: #1d1d1f; --muted: #6e6e73; --accent: #6c4cf5; }
    [data-theme="dark"] { color-scheme: dark; --text: #f5f5f7; --muted: #a1a1a6; --accent: #9580ff; }
    /* keep the background transparent: the desktop draws the card */
    html, body { margin: 0; height: 100%; background: transparent; }
    body { box-sizing: border-box; padding: 14px 16px; font: 13px system-ui, sans-serif; color: var(--text);
      display: flex; flex-direction: column; justify-content: space-between; cursor: default; }
    .name { font-weight: 600; color: var(--accent); }
    .big { font-size: 34px; font-weight: 600; letter-spacing: -0.02em; }
    .muted { color: var(--muted); }
    [data-size="small"] .wide { display: none; }
  </style>
</head>
<body>
  <div class="name" id="name"></div>
  <div class="big" id="time"></div>
  <div class="muted"><span class="wide">Click to open the app · </span><span id="user"></span></div>
  <script>
    const du = window.DesktopUltra;
    (async () => {
      const [app, w] = await Promise.all([du.app.info(), du.widget.info()]);
      document.body.dataset.size = w.size;
      du.on("widget", (w) => (document.body.dataset.size = w.size));
      document.querySelector("#name").textContent = app.name;
      document.querySelector("#user").textContent = app.user;
      const tick = () => (document.querySelector("#time").textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
      tick();
      setInterval(tick, 10000);
      document.body.onclick = () => du.app.open();
    })();
  </script>
</body>
</html>
`

const scaffoldIcon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8b6dff"/><stop offset="1" stop-color="#5a38e6"/></linearGradient></defs>
  <rect x="6" y="6" width="88" height="88" rx="21" fill="url(#g)"/>
  <path d="M34 30h32M34 50h32M34 70h20" stroke="#fff" stroke-width="8" stroke-linecap="round"/>
</svg>
`

func scaffoldHTML(backend bool) string {
	call := ""
	if backend {
		call = `
      document.querySelector("#ping").hidden = false;
      document.querySelector("#ping").onclick = async () => {
        const r = await du.backend.json("hello?name=" + encodeURIComponent(info.user));
        du.notify(r.message);
      };`
	}
	return `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <!-- the SDK: window.DesktopUltra (served by Desktop Ultra, no need to ship it) -->
  <script src="du-app.js"></script>
  <style>
    :root { color-scheme: light; --bg: #fff; --text: #1d1d1f; --muted: #6e6e73; --accent: #6c4cf5; }
    [data-theme="dark"] { color-scheme: dark; --bg: #1e1e20; --text: #f5f5f7; --muted: #a1a1a6; --accent: #9580ff; }
    body { margin: 0; padding: 24px; font: 13px system-ui, sans-serif; background: var(--bg); color: var(--text); }
    h1 { margin: 0 0 4px; font-size: 20px; }
    p { color: var(--muted); }
    pre { padding: 12px; border-radius: 8px; background: rgba(127,127,127,.12); white-space: pre-wrap; max-height: 300px; overflow: auto; }
    button { padding: 6px 14px; border: 0; border-radius: 7px; background: var(--accent); color: #fff; font: inherit; cursor: pointer; }
  </style>
</head>
<body>
  <h1 id="title">Hello</h1>
  <p id="who"></p>
  <button id="hi">Say hello</button>
  <button id="ping" hidden>Ask the backend</button>
  <pre id="file" hidden></pre>
  <script>
    const du = window.DesktopUltra;
    (async () => {
      const info = await du.app.info(); // { id, name, version, user, home, dark }
      document.querySelector("#title").textContent = info.name;
      document.querySelector("#who").textContent = "Running for " + info.user + ".";
      document.querySelector("#hi").onclick = () => du.notify("Hello from " + info.name + "!");` + call + `

      // opened with "Open With …" on a file (see "opens" in manifest.json)
      const args = await du.app.args(); // { file?: "/home/…" }
      if (args.file) {
        du.app.setTitle(args.file.split("/").pop());
        const pre = document.querySelector("#file");
        pre.hidden = false;
        pre.textContent = await du.fs.read(args.file);
      }
    })();
  </script>
</body>
</html>
`
}

const scaffoldBackend = `#!/usr/bin/env python3
"""Backend of the app: an HTTP server on the Unix socket $DU_APP_SOCKET.

Desktop Ultra starts it on demand, as the user, and stops it with the
session. The interface calls it with DesktopUltra.backend.json("path").
Keep data in $DU_APP_DATA. Any language works: listen on that socket.
"""
import json, os, socketserver
from http.server import BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/hello":
            name = parse_qs(url.query).get("name", ["you"])[0]
            self.reply(200, {"message": f"Hello {name}, from the backend!"})
        else:
            self.reply(404, {"error": "not found"})

    def reply(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def address_string(self):  # Unix socket: no client address
        return "desktop"

class Server(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True

sock = os.environ["DU_APP_SOCKET"]
with Server(sock, Handler) as server:
    os.chmod(sock, 0o600)
    server.serve_forever()
`

func scaffoldRequires() string {
	if selfupdate.IsDev(Version) {
		return ""
	}
	return Version
}

const requiresSince = "0.3.0"

var sdkSince = []struct{ call, version string }{
	{"menus.set", "0.2.0"},
	{"du.i18n", "0.5.0"},
	{"du.t(", "0.5.0"},
}

const translationsSince = "0.5.0"

// accountSince: from then on, an app's program is kept to its own data
// unless it asks for "account".
const accountSince = "0.6.0"

func RequiresWarnings(dir, requires string) []string {
	found := map[string]bool{}
	filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return nil
		}
		if e := strings.ToLower(filepath.Ext(p)); e != ".js" && e != ".html" && e != ".mjs" {
			return nil
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return nil
		}
		for _, f := range sdkSince {
			if strings.Contains(string(b), f.call) {
				found[f.call] = true
			}
		}
		return nil
	})
	var out []string
	if requires != "" && selfupdate.Newer(requiresSince, requires) {
		out = append(out, fmt.Sprintf("servers older than %s don't know \"requires\" and refuse the app: set %s or later", requiresSince, requiresSince))
	}
	if b, err := os.ReadFile(filepath.Join(dir, "manifest.json")); err == nil && strings.Contains(string(b), `"translations"`) &&
		(requires == "" || selfupdate.Newer(translationsSince, requires)) {
		out = append(out, fmt.Sprintf("servers older than %s don't know \"translations\" and refuse the app: set \"requires\": \"%s\" or later", translationsSince, translationsSince))
	}
	var m struct {
		Permissions []string
		Backend     json.RawMessage
	}
	if b, err := os.ReadFile(filepath.Join(dir, "manifest.json")); err == nil {
		json.Unmarshal(b, &m)
	}
	if slices.Contains(m.Permissions, "account") && (requires == "" || selfupdate.Newer(accountSince, requires)) {
		out = append(out, fmt.Sprintf("servers older than %s don't know the \"account\" permission and refuse the app: set \"requires\": \"%s\" or later", accountSince, accountSince))
	}
	if m.Backend != nil && !slices.Contains(m.Permissions, "account") && (requires == "" || selfupdate.Newer(accountSince, requires)) {
		out = append(out, fmt.Sprintf("with \"requires\" older than %s, the program runs with the user's rights, and users are told so: set \"requires\": \"%s\" to keep it to its own data", accountSince, accountSince))
	}
	for _, f := range sdkSince {
		if found[f.call] && (requires == "" || selfupdate.Newer(f.version, requires)) {
			out = append(out, fmt.Sprintf("%s needs Desktop Ultra %s: set \"requires\": \"%s\" or later in manifest.json", f.call, f.version, f.version))
		}
	}
	return out
}
