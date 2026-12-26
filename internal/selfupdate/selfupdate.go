// Package selfupdate finds Desktop Ultra's releases on GitHub and installs one.
//
// A release has an archive per architecture (desktop-ultra-linux-<arch>.tar.gz,
// the same bundle as `docker buildx build --target release`), SHA256SUMS and
// its minisign signature (see minisign.go).
// Installing one checks the signature, then the archive against the sum,
// then runs the install.sh inside it, which replaces the binary and restarts
// the service with the current settings. Where Desktop Ultra came from a .deb
// or an .rpm, the release's package is checked the same way and given to apt
// or dnf.
package selfupdate

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const Repo = "Zayddan/desktop-ultra"

// Unit is the transient systemd unit an update started from the desktop runs
// in: restarting desktop-ultra.service doesn't stop it.
const Unit = "desktop-ultra-update.service"

const maxArchive = 200 << 20

var versionRe = regexp.MustCompile(`^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$`)

func ValidVersion(v string) bool { return versionRe.MatchString(v) }

// Development builds (0.1.0-dev, dev) never offer updates.
func IsDev(v string) bool { return v == "" || v == "dev" || strings.HasSuffix(v, "-dev") }

type Release struct {
	Version   string `json:"version"`
	URL       string `json:"url"`
	Notes     string `json:"notes"`
	Published string `json:"published"`
}

func client() *http.Client { return &http.Client{Timeout: 5 * time.Minute} }

func Latest(ctx context.Context) (*Release, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", "https://api.github.com/repos/"+Repo+"/releases/latest", nil)
	req.Header.Set("Accept", "application/vnd.github+json")
	req.Header.Set("User-Agent", "desktop-ultra")
	res, err := client().Do(req)
	if err != nil {
		return nil, fmt.Errorf("couldn't reach GitHub: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return nil, errors.New("no release published yet")
	}
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("GitHub answered %s", res.Status)
	}
	var r struct {
		Tag       string `json:"tag_name"`
		URL       string `json:"html_url"`
		Body      string `json:"body"`
		Published string `json:"published_at"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&r); err != nil {
		return nil, err
	}
	v := strings.TrimPrefix(r.Tag, "v")
	if !ValidVersion(v) {
		return nil, fmt.Errorf("unexpected release tag %q", r.Tag)
	}
	return &Release{Version: v, URL: r.URL, Notes: r.Body, Published: r.Published}, nil
}

// Newer reports whether version a comes after b (pre-releases before their release).
func Newer(a, b string) bool {
	pa, pb := parse(a), parse(b)
	for i := 0; i < 3; i++ {
		if pa.n[i] != pb.n[i] {
			return pa.n[i] > pb.n[i]
		}
	}
	if pa.pre == "" || pb.pre == "" {
		return pa.pre == "" && pb.pre != ""
	}
	return pa.pre > pb.pre
}

type ver struct {
	n   [3]int
	pre string
}

func parse(v string) ver {
	v = strings.TrimPrefix(v, "v")
	main, pre, _ := strings.Cut(v, "-")
	var out ver
	for i, p := range strings.SplitN(main, ".", 3) {
		out.n[i], _ = strconv.Atoi(p)
	}
	out.pre = pre
	return out
}

func Arch() (string, error) {
	switch runtime.GOARCH {
	case "amd64", "arm64":
		return runtime.GOARCH, nil
	}
	return "", fmt.Errorf("no release is built for %s", runtime.GOARCH)
}

// Install downloads release version, checks its signature and checksum and
// runs its installer, writing what happens to out. Needs root.
func Install(ctx context.Context, current, version string, out io.Writer) error {
	if os.Geteuid() != 0 {
		return errors.New("updating needs root: run it with sudo")
	}
	arch, err := Arch()
	if err != nil {
		return err
	}
	if !ValidVersion(version) {
		return fmt.Errorf("not a version: %q", version)
	}
	keys := parseKeys(releaseKeys)
	if len(keys) == 0 {
		return errNoKey
	}
	base := "https://github.com/" + Repo + "/releases/download/v" + version + "/"
	kind := packaged()
	name := "desktop-ultra-linux-" + arch + "." + kind
	if kind == "" {
		name = "desktop-ultra-linux-" + arch + ".tar.gz"
	}

	fmt.Fprintf(out, "Downloading %s\n", base+name)
	sums, err := download(ctx, base+"SHA256SUMS", 1<<16)
	if err != nil {
		return err
	}
	sig, err := download(ctx, base+"SHA256SUMS.minisig", 1<<12)
	if err != nil {
		return fmt.Errorf("the release isn't signed (%w): not installed", err)
	}
	if err := checkRelease(keys, version, sums, sig); err != nil {
		return err
	}
	fmt.Fprintln(out, "Signature verified")
	want := ""
	sc := bufio.NewScanner(strings.NewReader(string(sums)))
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) == 2 && strings.TrimPrefix(f[1], "*") == name {
			want = f[0]
		}
	}
	if want == "" {
		return fmt.Errorf("SHA256SUMS doesn't list %s", name)
	}
	archive, err := download(ctx, base+name, maxArchive)
	if err != nil {
		return err
	}
	sum := sha256.Sum256(archive)
	if hex.EncodeToString(sum[:]) != strings.ToLower(want) {
		return errors.New("the download doesn't match its SHA-256: not installed")
	}
	fmt.Fprintln(out, "Checksum verified")

	dir, err := os.MkdirTemp("", "desktop-ultra-update-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	if kind != "" {
		file := filepath.Join(dir, name)
		if err := os.WriteFile(file, archive, 0o644); err != nil {
			return err
		}
		argv := packageCommand(kind, file, current, version)
		cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
		cmd.Env = append(os.Environ(), "DEBIAN_FRONTEND=noninteractive")
		cmd.Stdout, cmd.Stderr = out, out
		return cmd.Run()
	}
	if err := extract(archive, dir); err != nil {
		return err
	}
	script := filepath.Join(dir, "install.sh")
	if _, err := os.Stat(script); err != nil {
		return errors.New("the release has no install.sh")
	}
	cmd := exec.CommandContext(ctx, "sh", script)
	cmd.Dir = dir
	cmd.Env = append(os.Environ(), "DU_YES=1")
	cmd.Stdout, cmd.Stderr = out, out
	return cmd.Run()
}

// packaged says which package Desktop Ultra came from: deb, rpm, or "" when
// install.sh put it there.
func packaged() string {
	exe, err := os.Executable()
	if err != nil || exe != "/usr/bin/desktop-ultra" {
		return ""
	}
	if exec.Command("dpkg-query", "-S", exe).Run() == nil {
		return "deb"
	}
	if exec.Command("rpm", "-qf", exe).Run() == nil {
		return "rpm"
	}
	return ""
}

func packageCommand(kind, file, current, version string) []string {
	if kind == "deb" {
		return []string{"apt-get", "install", "-y", "--reinstall", "--allow-downgrades",
			"-o", "DPkg::Lock::Timeout=300", "-o", "Dpkg::Options::=--force-confold", file}
	}
	verb := "install"
	if version == current {
		verb = "reinstall"
	} else if Newer(current, version) {
		verb = "downgrade"
	}
	return []string{"dnf", verb, "-y", file}
}

func download(ctx context.Context, url string, limit int64) ([]byte, error) {
	req, _ := http.NewRequestWithContext(ctx, "GET", url, nil)
	req.Header.Set("User-Agent", "desktop-ultra")
	res, err := client().Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s: %s", path.Base(url), res.Status)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > limit {
		return nil, fmt.Errorf("%s is too big", path.Base(url))
	}
	return b, nil
}

// extract unpacks regular files and folders only, never outside dest.
func extract(archive []byte, dest string) error {
	gz, err := gzip.NewReader(bytes.NewReader(archive))
	if err != nil {
		return err
	}
	tr := tar.NewReader(gz)
	for {
		h, err := tr.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		name := path.Clean(strings.TrimPrefix(h.Name, "./"))
		if name == "." {
			continue
		}
		if strings.HasPrefix(name, "/") || name == ".." || strings.HasPrefix(name, "../") {
			return fmt.Errorf("unsafe path in the archive: %q", h.Name)
		}
		target := filepath.Join(dest, filepath.FromSlash(name))
		switch h.Typeflag {
		case tar.TypeDir:
			if err := os.MkdirAll(target, 0o755); err != nil {
				return err
			}
		case tar.TypeReg:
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
			_, err = io.Copy(f, tr)
			if cerr := f.Close(); err == nil {
				err = cerr
			}
			if err != nil {
				return err
			}
		case tar.TypeXGlobalHeader:
		default:
			return fmt.Errorf("unexpected entry in the archive: %s", h.Name)
		}
	}
}

// CLI runs `desktop-ultra update [-check] [-version X]`.
func CLI(current string, args []string) int {
	check, version := false, ""
	for i := 0; i < len(args); i++ {
		switch args[i] {
		case "-check", "--check":
			check = true
		case "-version", "--version":
			if i+1 < len(args) {
				i++
				version = strings.TrimPrefix(args[i], "v")
			}
		case "-y", "--yes":
		default:
			fmt.Fprintln(os.Stderr, "usage: desktop-ultra update [-check] [-version X.Y.Z]")
			return 2
		}
	}
	ctx := context.Background()
	if version == "" {
		r, err := Latest(ctx)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 1
		}
		if !Newer(r.Version, current) && !IsDev(current) {
			fmt.Printf("Desktop Ultra %s is up to date.\n", current)
			return 0
		}
		fmt.Printf("Desktop Ultra %s is available (installed: %s).\n", r.Version, current)
		if check {
			return 0
		}
		version = r.Version
	} else if check {
		fmt.Println("-check and -version don't go together.")
		return 2
	}
	if err := Install(ctx, current, version, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "update failed:", err)
		return 1
	}
	return 0
}
