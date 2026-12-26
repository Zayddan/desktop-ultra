package docker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"path"
	"reflect"
	"strconv"
	"strings"
	"time"
)

// PullQuery: the name and the tag apart; "latest" when none is given (with no
// tag at all, Docker would pull every tag of the repository).
func PullQuery(ref string) url.Values {
	if strings.Contains(ref, "@") {
		return url.Values{"fromImage": {ref}}
	}
	name, tag := ref, "latest"
	if i := strings.LastIndexByte(ref, ':'); i > strings.LastIndexByte(ref, '/') {
		name, tag = ref[:i], ref[i+1:]
	}
	return url.Values{"fromImage": {name}, "tag": {tag}}
}

// PullError: a pull answers 200, then streams its progress; a failure is an
// {"error": "..."} line in it.
func PullError(b []byte) string {
	for _, line := range bytes.Split(b, []byte("\n")) {
		var m struct{ Error string }
		if json.Unmarshal(line, &m) == nil && m.Error != "" {
			return m.Error
		}
	}
	return ""
}

func do(ctx context.Context, method, path string, q url.Values, body any) (*Response, error) {
	req := Request{Method: method, Path: path, Query: q}
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		req.Body = b
	}
	res, err := Do(ctx, req)
	if err != nil {
		return nil, err
	}
	return res, res.Err()
}

// UpdateResult: the container made again from the newer image.
type UpdateResult struct {
	ID      string `json:"id"`
	Warning string `json:"warning,omitempty"`
}

type inspected struct {
	ID     string `json:"Id"`
	Name   string
	Image  string // the image's id
	Config map[string]any
	State  struct{ Running bool }
	// raw: given back to Docker as it is
	HostConfig      json.RawMessage
	NetworkSettings struct {
		Networks map[string]map[string]any
	}
	Mounts []mountPoint
}

type mountPoint struct {
	Type, Name, Destination string
	RW                      bool
}

func (c *inspected) name() string { return strings.TrimPrefix(c.Name, "/") }

func (c *inspected) ref() string {
	ref, _ := c.Config["Image"].(string)
	return ref
}

// named is one image as Docker tells it: not the shape its list has.
type named struct {
	ID       string `json:"Id"`
	RepoTags []string
}

func inspect(ctx context.Context, id string) (*inspected, error) {
	res, err := do(ctx, "GET", "/containers/"+id+"/json", nil, nil)
	if err != nil {
		return nil, err
	}
	var c inspected
	if err := json.Unmarshal(res.Body, &c); err != nil {
		return nil, err
	}
	return &c, nil
}

// Update pulls the image of a container, then makes it again with the same
// settings. The image it ran is kept, to go back to. For Compose, the
// container stays up to date: its next up leaves it alone.
func Update(ctx context.Context, id string) (UpdateResult, error) {
	old, err := inspect(ctx, id)
	if err != nil {
		return UpdateResult{}, err
	}
	if names := networkUsers(ctx, old.ID); len(names) > 0 {
		return UpdateResult{}, errors.New(SharedNetwork + strings.Join(names, ", "))
	}
	ref := old.ref()
	if !ValidImageRef(ref) {
		return UpdateResult{}, errors.New("this container wasn't made from an image name")
	}
	keep(ctx, old.name(), ref, old.Image)
	res, err := do(ctx, "POST", "/images/create", PullQuery(ref), nil)
	if err == nil {
		if msg := PullError(res.Body); msg != "" {
			err = errors.New(msg)
		}
	}
	var pulled named
	if err == nil {
		if res, err = do(ctx, "GET", "/images/"+ref+"/json", nil, nil); err == nil {
			err = json.Unmarshal(res.Body, &pulled)
		}
	}
	var out UpdateResult
	if err == nil {
		out, err = remake(ctx, old, ref, pulled.ID, old.State.Running)
	}
	if err != nil {
		trimKept(context.WithoutCancel(ctx), old.name(), ref, old.Image)
		return UpdateResult{}, err
	}
	trimKept(ctx, old.name(), ref, pulled.ID)
	forgetGone(ctx)
	dropUnnamed(ctx, old.Image)
	return out, nil
}

// dropUnnamed deletes an image once it has no name left: Docker refuses
// while a container uses it.
func dropUnnamed(ctx context.Context, id string) {
	var left named
	if res, err := do(ctx, "GET", "/images/"+id+"/json", nil, nil); err == nil && json.Unmarshal(res.Body, &left) == nil && len(left.RepoTags) == 0 {
		do(ctx, "DELETE", "/images/"+id, nil, nil)
	}
}

// remake makes a container again from the image ref names now, with the same
// settings: name, ports, volumes, networks, restart policy. What came from
// the old image (its environment, command...) is left to the new one. When
// something fails, the old container is put back.
func remake(ctx context.Context, old *inspected, ref, image string, start bool) (UpdateResult, error) {
	var oldImage struct{ Config map[string]any }
	if res, err := do(ctx, "GET", "/images/"+old.Image+"/json", nil, nil); err == nil {
		json.Unmarshal(res.Body, &oldImage)
	}
	config := ownConfig(old.Config, oldImage.Config, old.ID)
	config["Image"] = ref
	// what Compose compares, to tell whether a container is out of date
	if labels, _ := config["Labels"].(map[string]any); labels["com.docker.compose.image"] != nil {
		labels["com.docker.compose.image"] = image
	}
	var host map[string]any
	if err := json.Unmarshal(old.HostConfig, &host); err != nil {
		return UpdateResult{}, err
	}
	if host["AutoRemove"] == true {
		return UpdateResult{}, errors.New("this container is removed when it stops (--rm): run it again instead")
	}
	keepVolumes(host, old.Mounts)
	config["HostConfig"] = host
	mode, _ := host["NetworkMode"].(string)
	if strings.HasPrefix(mode, "container:") {
		delete(config, "Hostname") // the other container's, which Docker refuses to be given
	}
	first, rest := splitNetworks(mode, old.NetworkSettings.Networks, old.ID)
	if first != nil {
		config["NetworkingConfig"] = map[string]any{"EndpointsConfig": first}
	}

	// the old one steps aside: stopped, renamed, kept until the new one runs
	if old.State.Running {
		if _, err := do(ctx, "POST", "/containers/"+old.ID+"/stop", nil, nil); err != nil {
			return UpdateResult{}, err
		}
	}
	name := old.name()
	aside := name + "-old-" + strconv.FormatInt(time.Now().Unix(), 10)
	if _, err := do(ctx, "POST", "/containers/"+old.ID+"/rename", url.Values{"name": {aside}}, nil); err != nil {
		putBack(ctx, old.ID, "", old.State.Running)
		return UpdateResult{}, err
	}
	res, err := do(ctx, "POST", "/containers/create", url.Values{"name": {name}}, config)
	if err != nil {
		putBack(ctx, old.ID, name, old.State.Running)
		return UpdateResult{}, err
	}
	var made struct {
		ID string `json:"Id"`
	}
	if err := json.Unmarshal(res.Body, &made); err != nil || made.ID == "" {
		putBack(ctx, old.ID, name, old.State.Running)
		return UpdateResult{}, errors.New("Docker didn't create the container")
	}
	fail := func(err error) (UpdateResult, error) {
		do(context.WithoutCancel(ctx), "DELETE", "/containers/"+made.ID, url.Values{"force": {"1"}}, nil)
		putBack(ctx, old.ID, name, old.State.Running)
		return UpdateResult{}, err
	}
	for net, ep := range rest {
		if _, err := do(ctx, "POST", "/networks/"+url.PathEscape(net)+"/connect", nil, map[string]any{"Container": made.ID, "EndpointConfig": ep}); err != nil {
			return fail(fmt.Errorf("network %s: %w", net, err))
		}
	}
	if start {
		if _, err := do(ctx, "POST", "/containers/"+made.ID+"/start", nil, nil); err != nil {
			return fail(err)
		}
	}
	out := UpdateResult{ID: made.ID}
	if _, err := do(ctx, "DELETE", "/containers/"+old.ID, url.Values{"force": {"1"}}, nil); err != nil {
		out.Warning = "the old container " + aside + " is still there: " + err.Error()
	}
	return out, nil
}

// keepVolumes gives the new container the volumes Docker made for the old
// one on its own (the image asks for one, no name was given): their data
// would stay behind.
func keepVolumes(host map[string]any, mounts []mountPoint) {
	if from, _ := host["VolumesFrom"].([]any); len(from) > 0 {
		return
	}
	known := map[string]bool{}
	binds, _ := host["Binds"].([]any)
	for _, b := range binds {
		if p := strings.Split(fmt.Sprint(b), ":"); len(p) > 1 {
			known[path.Clean(p[1])] = true
		}
	}
	asked, _ := host["Mounts"].([]any)
	for i, m := range asked {
		if m, ok := m.(map[string]any); ok {
			target := path.Clean(fmt.Sprint(m["Target"]))
			known[target] = true
			if src, _ := m["Source"].(string); m["Type"] == "volume" && src == "" {
				for _, v := range mounts {
					if v.Type == "volume" && v.Destination == target {
						m["Source"] = v.Name
						asked[i] = m
					}
				}
			}
		}
	}
	for _, v := range mounts {
		if v.Type != "volume" || v.Name == "" || known[v.Destination] {
			continue
		}
		bind := v.Name + ":" + v.Destination
		if !v.RW {
			bind += ":ro"
		}
		binds = append(binds, bind)
	}
	if len(binds) > 0 {
		host["Binds"] = binds
	}
}

// putBack gives the old container its name and state again.
func putBack(ctx context.Context, id, name string, running bool) {
	ctx = context.WithoutCancel(ctx)
	if name != "" {
		do(ctx, "POST", "/containers/"+id+"/rename", url.Values{"name": {name}}, nil)
	}
	if running {
		do(ctx, "POST", "/containers/"+id+"/start", nil, nil)
	}
}

// ownConfig: the container's settings without what it only got from its
// image, so the new image's take over.
func ownConfig(c, image map[string]any, id string) map[string]any {
	out := map[string]any{}
	for k, v := range c {
		out[k] = v
	}
	if h, _ := out["Hostname"].(string); h != "" && strings.HasPrefix(id, h) {
		delete(out, "Hostname") // Docker's default: the container's short id
	}
	if image == nil {
		return out
	}
	for _, k := range []string{"Cmd", "Entrypoint", "WorkingDir", "User", "ExposedPorts", "Volumes", "Healthcheck", "StopSignal", "Shell", "OnBuild"} {
		if v, ok := out[k]; ok && reflect.DeepEqual(v, image[k]) {
			delete(out, k)
		}
	}
	if env, ok := out["Env"].([]any); ok {
		from := map[any]bool{}
		if ie, ok := image["Env"].([]any); ok {
			for _, e := range ie {
				from[e] = true
			}
		}
		own := []any{}
		for _, e := range env {
			if !from[e] {
				own = append(own, e)
			}
		}
		out["Env"] = own
	}
	if labels, ok := out["Labels"].(map[string]any); ok {
		il, _ := image["Labels"].(map[string]any)
		own := map[string]any{}
		for k, v := range labels {
			if iv, ok := il[k]; !ok || !reflect.DeepEqual(iv, v) {
				own[k] = v
			}
		}
		out["Labels"] = own
	}
	return out
}

// splitNetworks: the network to create the container on (older Docker takes
// only one) and those to connect it to after. The endpoint keeps its fixed
// address and its aliases, not what Docker gave the old container.
func splitNetworks(mode string, nets map[string]map[string]any, id string) (map[string]any, map[string]any) {
	if mode == "host" || mode == "none" || strings.HasPrefix(mode, "container:") || len(nets) == 0 {
		return nil, nil
	}
	clean := func(ep map[string]any) map[string]any {
		out := map[string]any{}
		for _, k := range []string{"IPAMConfig", "Links", "DriverOpts"} {
			if v, ok := ep[k]; ok && v != nil && v != "" {
				out[k] = v
			}
		}
		if al, ok := ep["Aliases"].([]any); ok {
			keep := []any{}
			for _, a := range al {
				if s, _ := a.(string); s != "" && !strings.HasPrefix(id, s) {
					keep = append(keep, a)
				}
			}
			if len(keep) > 0 {
				out["Aliases"] = keep
			}
		}
		return out
	}
	firstName := mode
	if _, ok := nets[firstName]; !ok || mode == "default" {
		for n := range nets {
			firstName = n
			break
		}
	}
	first := map[string]any{firstName: clean(nets[firstName])}
	rest := map[string]any{}
	for n, ep := range nets {
		if n != firstName {
			rest[n] = clean(ep)
		}
	}
	return first, rest
}
