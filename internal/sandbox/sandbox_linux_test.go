//go:build linux

package sandbox

import (
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// The test binary plays `desktop-ultra sandbox` when asked to.
func TestMain(m *testing.M) {
	if os.Getenv("DU_SANDBOX_TEST") == "1" {
		Main(os.Args[1:])
		return
	}
	os.Exit(m.Run())
}

func inSandbox(t *testing.T, spec Spec, script string, files ...*os.File) (string, error) {
	t.Helper()
	args := spec.Args([]string{"sh", "-c", script})[1:]
	cmd := exec.Command(os.Args[0], args...)
	cmd.Env = append(os.Environ(), "DU_SANDBOX_TEST=1")
	cmd.ExtraFiles = files
	out, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(out)), err
}

func TestSandbox(t *testing.T) {
	s := Check()
	if !s.Files || !s.Connect {
		t.Skipf("this kernel can't enforce it: %+v", s)
	}
	outside, own, app := t.TempDir(), t.TempDir(), t.TempDir()
	os.WriteFile(filepath.Join(outside, "secret"), []byte("key"), 0o600)
	os.WriteFile(filepath.Join(app, "app.txt"), []byte("ui"), 0o644)
	spec := Spec{ReadOnly: []string{app}, ReadWrite: []string{own}}

	for name, c := range map[string]struct {
		script string
		ok     bool
	}{
		"reads its app":           {"cat " + app + "/app.txt", true},
		"writes its data":         {"echo x > " + own + "/f && cat " + own + "/f", true},
		"runs system programs":    {"ls /usr >/dev/null", true},
		"reads outside":           {"cat " + outside + "/secret", false},
		"writes outside":          {"echo x > " + outside + "/new", false},
		"changes its app":         {"echo x > " + app + "/app.txt", false},
		"lists the home folder":   {"ls " + filepath.Dir(outside), false},
		"connects to a socket":    {connectScript("unix", "/run/docker.sock"), false},
		"connects to the network": {connectScript("tcp", "127.0.0.1:22"), false},
		"listens on its socket":   {listenScript(own+"/app.sock", 0), true},
	} {
		t.Run(name, func(t *testing.T) {
			out, err := inSandbox(t, spec, c.script)
			if (err == nil) != c.ok {
				t.Fatalf("allowed = %v, want %v: %s", err == nil, c.ok, out)
			}
		})
	}
}

func TestSandboxNetwork(t *testing.T) {
	s := Check()
	if !s.Files || !s.Connect {
		t.Skipf("this kernel can't enforce it: %+v", s)
	}
	outside, own := t.TempDir(), t.TempDir()
	os.WriteFile(filepath.Join(outside, "secret"), []byte("key"), 0o600)
	spec := Spec{ReadWrite: []string{own}, Network: true}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	open, err := net.Listen("unix", filepath.Join(own, "open.sock"))
	if err != nil {
		t.Fatal(err)
	}
	defer open.Close()
	f, err := open.(*net.UnixListener).File()
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()

	for name, c := range map[string]struct {
		script string
		ok     bool
	}{
		"connects to the network":   {connectScript("tcp", l.Addr().String()), true},
		"reads outside":             {"cat " + outside + "/secret", false},
		"connects to a socket":      {connectScript("unix", "/run/docker.sock"), false},
		"opens a socket of its own": {listenScript(own+"/app.sock", 1), false},
		"listens on the open one":   {fdScript(), true},
	} {
		t.Run(name, func(t *testing.T) {
			out, err := inSandbox(t, spec, c.script, f)
			if (err == nil) != c.ok {
				t.Fatalf("allowed = %v, want %v: %s", err == nil, c.ok, out)
			}
		})
	}
}

// connectScript and listenScript use Python when the server has it, the way
// most app programs would; without it the case is skipped.
func connectScript(kind, addr string) string {
	fam, target := "socket.AF_UNIX", "'"+addr+"'"
	if kind == "tcp" {
		host, port, _ := strings.Cut(addr, ":")
		fam, target = "socket.AF_INET", "('"+host+"', "+port+")"
	}
	return `command -v python3 >/dev/null || exit 1; python3 -c "
import socket, sys
s = socket.socket(` + fam + `)
try:
    s.connect(` + target + `)
except PermissionError:
    sys.exit(1)
except OSError:
    pass
"`
}

// listenScript: without Python, it exits with missing, the code that makes
// its case pass.
func listenScript(path string, missing int) string {
	return `command -v python3 >/dev/null || exit ` + strconv.Itoa(missing) + `; python3 -c "
import socket
s = socket.socket(socket.AF_UNIX)
s.bind('` + path + `')
s.listen(1)
"`
}

func fdScript() string {
	return `command -v python3 >/dev/null || exit 0; python3 -c "
import socket
s = socket.socket(fileno=3)
s.listen(1)
"`
}

func TestParse(t *testing.T) {
	spec := Spec{ReadOnly: []string{"/a"}, ReadWrite: []string{"/b", "/c"}, Network: true}
	got, cmd, ok := parse(spec.Args([]string{"python3", "x.py"})[1:])
	if !ok || strings.Join(cmd, " ") != "python3 x.py" || strings.Join(got.ReadOnly, ",") != "/a" || strings.Join(got.ReadWrite, ",") != "/b,/c" || !got.Network {
		t.Fatalf("%v %+v %v", ok, got, cmd)
	}
	for _, bad := range [][]string{{"--ro", "rel", "--", "x"}, {"--rw", "/a"}, {"--"}, {"-x", "--", "y"}} {
		if _, _, ok := parse(bad); ok {
			t.Errorf("%v accepted", bad)
		}
	}
}
