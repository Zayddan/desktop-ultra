package docker

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// The image a container ran before its update is kept under a tag of its
// own, so Docker holds everything there is to know: nothing to keep in step,
// and removing unused images frees it like any other. The tag says which
// container it is for, which image name it stood for (going from nginx:1.25
// to nginx:1.26 by hand isn't an update of 1.26), and when it was kept.
const PreviousRepo = "desktop-ultra/previous"

var previousTag = regexp.MustCompile(`^` + PreviousRepo + `:(.+)\.([0-9a-f]{8})\.([0-9]{9,12})$`)

type Image struct {
	ID       string `json:"Id"`
	RepoTags []string
	Created  int64
	Labels   map[string]string
}

// Previous is an image a container can go back to.
type Previous struct {
	ID      string `json:"id"`
	Created int64  `json:"created"` // Unix ms
	Version string `json:"version,omitempty"`
}

type kept struct {
	tag, name, ref string
	at             int64
	image          Image
}

func refHash(ref string) string {
	h := sha256.Sum256([]byte(ref))
	return hex.EncodeToString(h[:4])
}

// PreviousQuery lists the images kept.
func PreviousQuery() url.Values {
	return url.Values{"filters": {`{"reference":["` + PreviousRepo + `"]}`}}
}

// PreviousOf is the container a tag was kept for.
func PreviousOf(tag string) (string, bool) {
	m := previousTag.FindStringSubmatch(tag)
	if m == nil {
		return "", false
	}
	return m[1], true
}

// keptImages is the images kept, the latest first.
func keptImages(images []Image) []kept {
	var list []kept
	for _, im := range images {
		for _, t := range im.RepoTags {
			if m := previousTag.FindStringSubmatch(t); m != nil {
				at, _ := strconv.ParseInt(m[3], 10, 64)
				list = append(list, kept{tag: t, name: m[1], ref: m[2], at: at, image: im})
			}
		}
	}
	slices.SortStableFunc(list, func(a, b kept) int { return int(b.at - a.at) })
	return list
}

func findKept(list []kept, name, ref, current string) *kept {
	for i, k := range list {
		if k.name == name && k.ref == refHash(ref) && k.image.ID != current {
			return &list[i]
		}
	}
	return nil
}

// FindPrevious is what the container name, made from ref and running the
// image current, can go back to; nil when there's nothing.
func FindPrevious(images []Image, name, ref, current string) *Previous {
	k := findKept(keptImages(images), name, ref, current)
	if k == nil {
		return nil
	}
	return &Previous{ID: k.image.ID, Created: k.image.Created * 1000, Version: k.image.Labels["org.opencontainers.image.version"]}
}

func listKept(ctx context.Context) ([]kept, error) {
	res, err := do(ctx, "GET", "/images/json", PreviousQuery(), nil)
	if err != nil {
		return nil, err
	}
	var images []Image
	if err := json.Unmarshal(res.Body, &images); err != nil {
		return nil, err
	}
	return keptImages(images), nil
}

func tagImage(ctx context.Context, image, repo, tag string) error {
	_, err := do(ctx, "POST", "/images/"+image+"/tag", url.Values{"repo": {repo}, "tag": {tag}}, nil)
	return err
}

// untag forgets an image kept; Docker deletes it when nothing else needs it.
func untag(ctx context.Context, tag string) { do(ctx, "DELETE", "/images/"+tag, nil, nil) }

// keep tags the image a container runs, before something changes it, and
// forgets those kept for it before, but the one it can go back to now: the
// update may turn out to change nothing.
func keep(ctx context.Context, name, ref, current string) error {
	if len(name) > 100 || strings.Contains(ref, "@") || !ValidImageRef(ref) {
		return errors.New("the previous image can't be kept")
	}
	list, err := listKept(ctx)
	if err != nil {
		return err
	}
	tag := name + "." + refHash(ref) + "." + strconv.FormatInt(time.Now().Unix(), 10)
	if err := tagImage(ctx, current, PreviousRepo, tag); err != nil {
		return err
	}
	before := findKept(list, name, ref, current)
	for _, k := range list {
		if k.name == name && (before == nil || k.tag != before.tag) && k.tag != PreviousRepo+":"+tag {
			untag(ctx, k.tag)
		}
	}
	return nil
}

// trimKept leaves only what the container can go back to.
func trimKept(ctx context.Context, name, ref, current string) {
	list, err := listKept(ctx)
	if err != nil {
		return
	}
	before := findKept(list, name, ref, current)
	for _, k := range list {
		if k.name == name && (before == nil || k.tag != before.tag) {
			untag(ctx, k.tag)
		}
	}
}

// ComposeChanges are the actions that may give containers a newer image.
var ComposeChanges = map[string]bool{"up": true, "update": true, "redeploy": true}

type listed struct {
	ID         string `json:"Id"`
	Names      []string
	Labels     map[string]string
	HostConfig struct{ NetworkMode string }
}

func listContainers(ctx context.Context) ([]listed, error) {
	res, err := do(ctx, "GET", "/containers/json", url.Values{"all": {"1"}}, nil)
	if err != nil {
		return nil, err
	}
	var all []listed
	err = json.Unmarshal(res.Body, &all)
	return all, err
}

// KeepProject keeps the images a project's containers run, before a job
// changes them.
func KeepProject(ctx context.Context, project string) {
	all, err := listContainers(ctx)
	if err != nil {
		return
	}
	for _, c := range all {
		if c.Labels["com.docker.compose.project"] != project {
			continue
		}
		if in, err := inspect(ctx, c.ID); err == nil {
			keep(ctx, in.name(), in.ref(), in.Image)
		}
	}
	forgetGone(ctx)
}

// forgetGone forgets the images kept for containers that no longer exist.
func forgetGone(ctx context.Context) {
	all, err := listContainers(ctx)
	if err != nil {
		return
	}
	names := map[string]bool{}
	for _, c := range all {
		for _, n := range c.Names {
			names[strings.TrimPrefix(n, "/")] = true
		}
	}
	list, err := listKept(ctx)
	if err != nil {
		return
	}
	for _, k := range list {
		if !names[k.name] {
			untag(ctx, k.tag)
		}
	}
}

// SharedNetwork starts the error of a container others get their network from.
const SharedNetwork = "other containers use its network: "

// Rollback makes a container again from the image it ran before its update,
// which takes back the image's name. Compose sees nothing to change: its
// next update brings the newer image again.
func Rollback(ctx context.Context, id string) (UpdateResult, error) {
	old, err := inspect(ctx, id)
	if err != nil {
		return UpdateResult{}, err
	}
	ref := old.ref()
	list, err := listKept(ctx)
	if err != nil {
		return UpdateResult{}, err
	}
	prev := findKept(list, old.name(), ref, old.Image)
	if prev == nil {
		return UpdateResult{}, errors.New("the previous image is no longer on this server")
	}
	if names := networkUsers(ctx, old.ID); len(names) > 0 {
		return UpdateResult{}, errors.New(SharedNetwork + strings.Join(names, ", "))
	}
	q := PullQuery(ref)
	repo, tag := q.Get("fromImage"), q.Get("tag")
	var now named
	if res, err := do(ctx, "GET", "/images/"+ref+"/json", nil, nil); err == nil {
		json.Unmarshal(res.Body, &now)
	}
	if err := tagImage(ctx, prev.image.ID, repo, tag); err != nil {
		return UpdateResult{}, err
	}
	out, err := remake(ctx, old, ref, prev.image.ID, true)
	if err != nil {
		if now.ID != "" {
			tagImage(context.WithoutCancel(ctx), now.ID, repo, tag)
		}
		return UpdateResult{}, err
	}
	trimKept(ctx, old.name(), ref, prev.image.ID)
	dropUnnamed(ctx, old.Image)
	return out, nil
}

// networkUsers is the containers that would lose their network with this one.
func networkUsers(ctx context.Context, id string) []string {
	all, _ := listContainers(ctx)
	var names []string
	for _, c := range all {
		if c.HostConfig.NetworkMode == "container:"+id && len(c.Names) > 0 {
			names = append(names, strings.TrimPrefix(c.Names[0], "/"))
		}
	}
	return names
}
