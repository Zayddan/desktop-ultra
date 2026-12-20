package docker

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRunSpecCheck(t *testing.T) {
	good := RunSpec{
		Image: "nginx:alpine", Name: "web", Restart: "unless-stopped",
		Ports:  []PortSpec{{Host: 8080, Container: 80}},
		Mounts: []MountSpec{{Source: "/srv/site", Target: "/usr/share/nginx/html", ReadOnly: true}, {Source: "cache", Target: "/data"}},
		Env:    []string{"TZ=Europe/Paris", "EMPTY="},
	}
	if err := good.Check(); err != nil {
		t.Fatalf("good spec: %v", err)
	}
	if good.Ports[0].Proto != "tcp" {
		t.Errorf("default proto: %q", good.Ports[0].Proto)
	}
	var body struct {
		Image        string
		Env          []string
		ExposedPorts map[string]struct{}
		HostConfig   struct {
			PortBindings  map[string][]map[string]string
			Binds         []string
			RestartPolicy struct{ Name string }
		}
	}
	if err := json.Unmarshal(good.createBody(), &body); err != nil {
		t.Fatal(err)
	}
	if body.HostConfig.PortBindings["80/tcp"][0]["HostPort"] != "8080" {
		t.Errorf("bindings: %v", body.HostConfig.PortBindings)
	}
	if strings.Join(body.HostConfig.Binds, " ") != "/srv/site:/usr/share/nginx/html:ro cache:/data" {
		t.Errorf("binds: %v", body.HostConfig.Binds)
	}
	if body.HostConfig.RestartPolicy.Name != "unless-stopped" {
		t.Errorf("restart: %v", body.HostConfig.RestartPolicy)
	}

	bad := []RunSpec{
		{Image: "../etc"},
		{Image: "nginx", Name: "-x"},
		{Image: "nginx", Restart: "sometimes"},
		{Image: "nginx", Ports: []PortSpec{{Host: 0, Container: 80}}},
		{Image: "nginx", Ports: []PortSpec{{Host: 80, Container: 80, Proto: "sctp"}}},
		{Image: "nginx", Ports: []PortSpec{{Host: 80, Container: 80}, {Host: 80, Container: 81}}},
		{Image: "nginx", Mounts: []MountSpec{{Source: "/a", Target: "data"}}},
		{Image: "nginx", Mounts: []MountSpec{{Source: "/a:/b", Target: "/data"}}},
		{Image: "nginx", Mounts: []MountSpec{{Source: "../x", Target: "/data"}}},
		{Image: "nginx", Env: []string{"NOVALUE"}},
		{Image: "nginx", Env: []string{"1X=y"}},
	}
	for i, s := range bad {
		if err := s.Check(); err == nil {
			t.Errorf("bad spec %d accepted: %+v", i, s)
		}
	}
}

func TestComposeProject(t *testing.T) {
	dir := t.TempDir()
	p := ComposeProject{Name: "shop", Dir: dir + "/./"}
	if err := p.Check(); err != nil {
		t.Fatal(err)
	}
	if p.Dir != filepath.Clean(dir) || p.File != filepath.Join(dir, "compose.yaml") {
		t.Errorf("cleaned: %+v", p)
	}
	argv := ComposeArgv(p, p.File, ComposeActions["up"]...)
	want := []string{"docker", "compose", "--progress", "plain", "--ansi", "never", "--project-name", "shop", "--project-directory", p.Dir, "--file", p.File, "up", "--detach", "--remove-orphans"}
	if strings.Join(argv, " ") != strings.Join(want, " ") {
		t.Errorf("argv: %v", argv)
	}
	for _, b := range []ComposeProject{
		{Name: "Shop", Dir: dir},
		{Name: "-shop", Dir: dir},
		{Name: "shop", Dir: "relative"},
		{Name: "shop", Dir: filepath.Join(dir, "missing")},
	} {
		if err := b.Check(); err == nil {
			t.Errorf("bad project accepted: %+v", b)
		}
	}
	os.WriteFile(filepath.Join(dir, "other.yml"), nil, 0o644)
	p = ComposeProject{Name: "shop", Dir: dir, File: "other.yml"}
	if p.Check() != nil || p.File != filepath.Join(dir, "other.yml") {
		t.Errorf("relative file: %+v", p)
	}
	if ComposeUnit("shop") != "desktop-ultra-compose-shop.service" {
		t.Error(ComposeUnit("shop"))
	}
}
