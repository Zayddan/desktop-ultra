package monitor

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"

	"desktop-ultra/internal/docker"
)

type containerInfo struct {
	ID     string
	Names  []string
	Image  string
	State  string
	Status string
	Labels map[string]string
	exit   *docker.Exit // when it may have failed
}

func (c containerInfo) name() string {
	if len(c.Names) > 0 {
		return strings.TrimPrefix(c.Names[0], "/")
	}
	return c.ID[:min(12, len(c.ID))]
}

func listContainers(ctx context.Context) ([]containerInfo, bool) {
	if !docker.Installed() {
		return nil, false
	}
	res, err := docker.Do(ctx, docker.Request{Method: "GET", Path: "/containers/json", Query: url.Values{"all": {"1"}}})
	if err != nil || res.Err() != nil {
		return nil, false
	}
	var list []containerInfo
	if json.Unmarshal(res.Body, &list) != nil {
		return nil, false
	}
	for i, c := range list {
		if !docker.MayHaveFailed(c.Status) {
			continue
		}
		res, err := docker.Do(ctx, docker.Request{Method: "GET", Path: "/containers/" + c.ID + "/json"})
		if err != nil || res.Err() != nil {
			continue
		}
		var e docker.Exit
		if json.Unmarshal(res.Body, &e) == nil {
			list[i].exit = &e
		}
	}
	return list, true
}

// containerAlerts: containers that stopped on an error, restart over and over,
// or fail their health check. A container someone stopped is left alone.
func containerAlerts(list []containerInfo) []Alert {
	var out []Alert
	for _, c := range list {
		name := c.name()
		a := Alert{ID: "container:" + name, App: "containers", Critical: true, Args: map[string]any{"name": name}}
		switch {
		case c.State == "restarting":
			a.Text, a.Code = fmt.Sprintf("Container “%s” keeps restarting", name), "container_restarting"
		case c.State == "dead":
			a.Text, a.Code = fmt.Sprintf("Container “%s” is dead", name), "container_dead"
		case c.State == "exited":
			if c.exit == nil || !c.exit.Failed() {
				continue
			}
			if code := c.exit.State.ExitCode; c.exit.State.OOMKilled {
				a.Text, a.Code = fmt.Sprintf("Container “%s” was killed (out of memory?)", name), "container_oom"
			} else {
				a.Text, a.Code = fmt.Sprintf("Container “%s” stopped with error %d", name, code), "container_exited"
				a.Args["code"] = code
			}
		case c.State == "running" && strings.Contains(c.Status, "(unhealthy)"):
			a.Text, a.Code = fmt.Sprintf("Container “%s” is unhealthy", name), "container_unhealthy"
			a.Critical = false
		default:
			continue
		}
		out = append(out, a)
	}
	return out
}

// a name to ask the registry about: not an image ID nor pinned to a digest
var imageRefRe = regexp.MustCompile(`^[a-z0-9][a-z0-9._/:-]*$`)

const imagesEvery = 6 * time.Hour

// imageAlerts asks the registries, through Docker, whether the images of
// running containers have a newer version under the same tag. Answers are
// kept a few hours: registries limit how often they may be asked.
func (w *Watcher) imageAlerts(ctx context.Context, list []containerInfo) []Alert {
	refs := map[string]bool{}
	for _, c := range list {
		if c.State == "running" && imageRefRe.MatchString(c.Image) && !strings.HasPrefix(c.Image, "sha256:") {
			refs[c.Image] = true
		}
	}
	names := make([]string, 0, len(refs))
	for r := range refs {
		names = append(names, r)
	}
	sort.Strings(names)
	if len(names) > 40 {
		names = names[:40]
	}

	if w.images == nil {
		w.images = map[string]imageCheck{}
	}
	var out []Alert
	for _, ref := range names {
		ch, ok := w.images[ref]
		if !ok || time.Since(ch.at) > imagesEvery {
			newer, err := newerImage(ctx, ref)
			if err != nil {
				// keep the last answer; ask again at the next check
				if !ok {
					continue
				}
			} else {
				ch = imageCheck{newer: newer, at: time.Now()}
				w.images[ref] = ch
			}
		}
		if ch.newer {
			out = append(out, Alert{ID: "image:" + ref, Text: fmt.Sprintf("A newer “%s” image is available", ref), App: "containers", Code: "image_newer", Args: map[string]any{"ref": ref}})
		}
	}
	return out
}

type imageCheck struct {
	newer bool
	at    time.Time
}

func newerImage(ctx context.Context, ref string) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	res, err := docker.Do(ctx, docker.Request{Method: "GET", Path: "/distribution/" + ref + "/json"})
	if err != nil {
		return false, err
	}
	if err := res.Err(); err != nil {
		return false, err
	}
	var dist struct{ Descriptor struct{ Digest string } }
	if err := json.Unmarshal(res.Body, &dist); err != nil || dist.Descriptor.Digest == "" {
		return false, fmt.Errorf("%s: no digest from the registry", ref)
	}
	res, err = docker.Do(ctx, docker.Request{Method: "GET", Path: "/images/" + ref + "/json"})
	if err != nil {
		return false, err
	}
	if err := res.Err(); err != nil {
		return false, err
	}
	var img struct{ RepoDigests []string }
	if err := json.Unmarshal(res.Body, &img); err != nil {
		return false, err
	}
	if len(img.RepoDigests) == 0 {
		return false, nil // built here, never pulled
	}
	for _, d := range img.RepoDigests {
		if strings.HasSuffix(d, "@"+dist.Descriptor.Digest) {
			return false, nil
		}
	}
	return true, nil
}
