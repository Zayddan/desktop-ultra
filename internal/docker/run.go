package docker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
)

// RunSpec is a container to create and start from an image: the request is
// built here, never taken as is from the page.
type RunSpec struct {
	Image   string      `json:"image"`
	Name    string      `json:"name,omitempty"`
	Ports   []PortSpec  `json:"ports,omitempty"`
	Mounts  []MountSpec `json:"mounts,omitempty"`
	Env     []string    `json:"env,omitempty"`
	Restart string      `json:"restart,omitempty"` // no, always, unless-stopped, on-failure
	Network string      `json:"network,omitempty"` // a network's name; Docker's default when empty
}

type PortSpec struct {
	Host      int    `json:"host"`
	Container int    `json:"container"`
	Proto     string `json:"proto,omitempty"` // tcp (default), udp
}

// MountSpec: a folder of the server (an absolute path) or a named volume.
type MountSpec struct {
	Source   string `json:"source"`
	Target   string `json:"target"`
	ReadOnly bool   `json:"readOnly,omitempty"`
}

var (
	// "nginx", "nginx:1.27-alpine", "ghcr.io/owner/app:v2", "redis@sha256:…"
	imageRefRe      = regexp.MustCompile(`^[a-z0-9][a-z0-9._/-]{0,200}(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(@sha256:[a-f0-9]{64})?$|^[a-z0-9.-]+(:[0-9]+)?/[a-z0-9._/-]{1,200}(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,127})?(@sha256:[a-f0-9]{64})?$`)
	containerNameRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)
	volumeNameRe    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)
	envKeyRe        = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_.]{0,127}$`)
)

// ValidImageRef: a name Docker can pull, never a path.
func ValidImageRef(ref string) bool {
	return imageRefRe.MatchString(ref) && !strings.Contains(ref, "..") && !strings.Contains(ref, "//")
}

func ValidContainerName(name string) bool { return containerNameRe.MatchString(name) }

// Check reports what's wrong in the spec, in words for the page.
func (s *RunSpec) Check() error {
	s.Image = strings.TrimSpace(s.Image)
	if !ValidImageRef(s.Image) {
		return errors.New("invalid image name: try nginx, nginx:alpine or ghcr.io/owner/app:tag")
	}
	if s.Name != "" && !ValidContainerName(s.Name) {
		return errors.New("invalid container name: letters, digits, _ . and -")
	}
	if s.Network != "" && !ValidContainerName(s.Network) {
		return errors.New("invalid network name")
	}
	switch s.Restart {
	case "", "no", "always", "unless-stopped", "on-failure":
	default:
		return errors.New("invalid restart policy")
	}
	if len(s.Ports) > 64 || len(s.Mounts) > 64 || len(s.Env) > 256 {
		return errors.New("too many settings")
	}
	seen := map[string]bool{}
	for i := range s.Ports {
		p := &s.Ports[i]
		if p.Proto == "" {
			p.Proto = "tcp"
		}
		if p.Proto != "tcp" && p.Proto != "udp" {
			return errors.New("a port is tcp or udp")
		}
		if p.Host < 1 || p.Host > 65535 || p.Container < 1 || p.Container > 65535 {
			return errors.New("ports go from 1 to 65535")
		}
		k := strconv.Itoa(p.Host) + "/" + p.Proto
		if seen[k] {
			return fmt.Errorf("port %s is published twice", k)
		}
		seen[k] = true
	}
	for _, m := range s.Mounts {
		if !path.IsAbs(m.Target) || strings.ContainsAny(m.Target, ":,\x00") {
			return errors.New("a mount's path in the container must be absolute: /data")
		}
		if path.IsAbs(m.Source) {
			if strings.ContainsAny(m.Source, ":,\x00") {
				return errors.New("a folder's path can't contain : or ,")
			}
		} else if !volumeNameRe.MatchString(m.Source) {
			return errors.New("a mount is a folder (an absolute path) or a volume name")
		}
	}
	for _, e := range s.Env {
		k, _, ok := strings.Cut(e, "=")
		if !ok || !envKeyRe.MatchString(k) || strings.ContainsRune(e, 0) {
			return fmt.Errorf("invalid variable %q: NAME=value", k)
		}
	}
	return nil
}

func (s RunSpec) createBody() json.RawMessage {
	exposed := map[string]struct{}{}
	bindings := map[string][]map[string]string{}
	for _, p := range s.Ports {
		k := strconv.Itoa(p.Container) + "/" + p.Proto
		exposed[k] = struct{}{}
		bindings[k] = append(bindings[k], map[string]string{"HostPort": strconv.Itoa(p.Host)})
	}
	binds := []string{}
	for _, m := range s.Mounts {
		b := path.Clean(m.Source) + ":" + path.Clean(m.Target)
		if !path.IsAbs(m.Source) {
			b = m.Source + ":" + path.Clean(m.Target)
		}
		if m.ReadOnly {
			b += ":ro"
		}
		binds = append(binds, b)
	}
	restart := s.Restart
	if restart == "" {
		restart = "no"
	}
	host := map[string]any{
		"PortBindings":  bindings,
		"Binds":         binds,
		"RestartPolicy": map[string]string{"Name": restart},
	}
	if s.Network != "" {
		host["NetworkMode"] = s.Network
	}
	b, _ := json.Marshal(map[string]any{
		"Image":        s.Image,
		"Env":          s.Env,
		"ExposedPorts": exposed,
		"Labels":       map[string]string{"desktop-ultra.created": "1"},
		"HostConfig":   host,
	})
	return b
}

// Run creates the container and starts it; its id. A missing image is an
// *APIError with Status 404 (pull it first). An error with an id: created,
// but it didn't start.
func Run(ctx context.Context, s RunSpec) (string, error) {
	if err := s.Check(); err != nil {
		return "", err
	}
	q := url.Values{}
	if s.Name != "" {
		q.Set("name", s.Name)
	}
	res, err := Do(ctx, Request{Method: "POST", Path: "/containers/create", Query: q, Body: s.createBody()})
	if err != nil {
		return "", err
	}
	if err := res.Err(); err != nil {
		return "", err
	}
	var c struct {
		ID string `json:"Id"`
	}
	if err := json.Unmarshal(res.Body, &c); err != nil || c.ID == "" {
		return "", errors.New("Docker didn't create the container")
	}
	res, err = Do(ctx, Request{Method: "POST", Path: "/containers/" + c.ID + "/start"})
	if err != nil {
		return c.ID, err
	}
	if err := res.Err(); err != nil {
		// created but not started (a port already taken...): the id says it is there
		return c.ID, err
	}
	return c.ID, nil
}

// RunResult: the new container, and why it didn't start when it didn't.
type RunResult struct {
	ID      string `json:"id"`
	Warning string `json:"warning,omitempty"`
}

// RunChecked is Run with a container that was created but didn't start
// counted as done, with a warning: it is there, to fix and start.
func RunChecked(ctx context.Context, s RunSpec) (RunResult, error) {
	id, err := Run(ctx, s)
	if err != nil && id != "" {
		return RunResult{ID: id, Warning: err.Error()}, nil
	}
	return RunResult{ID: id}, err
}
