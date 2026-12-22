package worker

// Newer images for the containers: the digest the registry gives for each
// image's tag (asked through Docker, with its mirrors and proxy) against the
// one pulled, and the image each container runs against the one its tag
// points to now.

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"desktop-ultra/internal/docker"
)

type imageUpdates struct {
	Checked int64 `json:"checked"` // Unix ms, 0 when never
	Running bool  `json:"running"`
	// Containers: id -> "update" (newer in the registry, or pulled and not
	// running yet) or "current". Those it couldn't tell are left out.
	Containers map[string]string `json:"containers"`
	// Errors: image -> why it couldn't be checked
	Errors map[string]string `json:"errors,omitempty"`
}

// imageUpdatesGet: GET /api/docker/updates -> the last check.
func (h *handler) imageUpdatesGet(w http.ResponseWriter, r *http.Request) {
	h.docker.mu.Lock()
	u := h.docker.updates
	h.docker.mu.Unlock()
	if u.Containers == nil {
		u.Containers = map[string]string{}
	}
	writeJSON(w, http.StatusOK, u)
}

// imageUpdatesCheck: POST /api/docker/updates -> checks now, then answers.
func (h *handler) imageUpdatesCheck(w http.ResponseWriter, r *http.Request) {
	h.docker.mu.Lock()
	if h.docker.updates.Running {
		h.docker.mu.Unlock()
		writeErr(w, httpError{status: http.StatusConflict, msg: "already checking"})
		return
	}
	h.docker.updates.Running = true
	h.docker.mu.Unlock()

	u, err := h.checkImages(r.Context())
	h.docker.mu.Lock()
	if err == nil {
		h.docker.updates = u
	}
	h.docker.updates.Running = false
	u = h.docker.updates
	h.docker.mu.Unlock()
	if err != nil {
		dockerErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, u)
}

// looksLikeImageID: what `docker ps` shows instead of the name once the tag moved
var looksLikeImageID = regexp.MustCompile(`^(sha256:)?[0-9a-f]{12,64}$`)

func (h *handler) checkImages(ctx context.Context) (imageUpdates, error) {
	out := imageUpdates{Containers: map[string]string{}, Errors: map[string]string{}}
	list, err := h.listContainers(ctx, nil)
	if err != nil {
		return out, err
	}
	byRef := map[string][]containerItem{}
	for _, c := range list {
		ref := c.Image
		if looksLikeImageID.MatchString(ref) {
			// its tag moved to another image since: the name it was made from
			var in struct{ Config struct{ Image string } }
			if h.dockerJSON(ctx, "/containers/"+c.ID+"/json", nil, &in) != nil || in.Config.Image == "" || looksLikeImageID.MatchString(in.Config.Image) {
				continue
			}
			ref = in.Config.Image
		}
		byRef[ref] = append(byRef[ref], c)
	}

	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 4)
	for ref, cs := range byRef {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			states, why := h.checkImage(ctx, ref, cs)
			mu.Lock()
			defer mu.Unlock()
			for id, s := range states {
				out.Containers[id] = s
			}
			if why != "" {
				out.Errors[ref] = why
			}
		}()
	}
	wg.Wait()
	out.Checked = time.Now().UnixMilli()
	return out, nil
}

// checkImage: the state of the containers made from ref, or why it can't tell.
func (h *handler) checkImage(ctx context.Context, ref string, cs []containerItem) (map[string]string, string) {
	if strings.Contains(ref, "@") {
		return nil, "" // pinned to a digest: it can't change
	}
	var local struct {
		ID          string `json:"Id"`
		RepoDigests []string
	}
	if err := h.dockerJSON(ctx, "/images/"+ref+"/json", nil, &local); err != nil {
		return nil, ""
	}
	if len(local.RepoDigests) == 0 {
		return nil, "" // built on this server
	}
	cctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var dist struct{ Descriptor struct{ Digest string } }
	if err := h.dockerJSON(cctx, "/distribution/"+ref+"/json", nil, &dist); err != nil {
		var ae *docker.APIError
		if errors.As(err, &ae) {
			return nil, ae.Message
		}
		return nil, err.Error()
	}
	remote := dist.Descriptor.Digest
	if remote == "" {
		return nil, "the registry didn't give a digest"
	}
	pulled := false
	for _, d := range local.RepoDigests {
		if strings.HasSuffix(d, "@"+remote) {
			pulled = true
		}
	}
	states := map[string]string{}
	for _, c := range cs {
		if !pulled || c.ImageID != local.ID {
			states[c.ID] = "update"
		} else {
			states[c.ID] = "current"
		}
	}
	return states, ""
}
