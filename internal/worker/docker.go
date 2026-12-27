package worker

// Containers: the Docker Engine API, for the Containers app. Requests go to
// the daemon directly when this account may use its socket (the docker
// group), otherwise through the administrative helper.

import (
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"desktop-ultra/internal/docker"
)

type dockerState struct {
	mu        sync.Mutex
	direct    bool
	checkedAt time.Time
	pulls     []*imagePull
	compose   map[string]*composeJob // the last job of each project
	updates   imageUpdates
}

type imagePull struct {
	Image    string `json:"image"`
	Running  bool   `json:"running"`
	Error    string `json:"error,omitempty"`
	Started  int64  `json:"started"`
	Finished int64  `json:"finished,omitempty"`
}

// directDocker: may this account use the socket itself? Checked every 30 s
// (joining the docker group needs a new session anyway).
func (h *handler) directDocker(ctx context.Context) bool {
	h.docker.mu.Lock()
	defer h.docker.mu.Unlock()
	if time.Since(h.docker.checkedAt) > 30*time.Second {
		h.docker.direct = docker.Reachable(ctx)
		h.docker.checkedAt = time.Now()
	}
	return h.docker.direct
}

func (h *handler) dockerDo(ctx context.Context, req docker.Request) (*docker.Response, error) {
	var res *docker.Response
	if h.directDocker(ctx) {
		var err error
		if res, err = docker.Do(ctx, req); err != nil {
			return nil, err
		}
	} else {
		op := "docker"
		if req.Path == "/images/create" {
			op = "docker-pull"
		}
		if err := h.adminCall(ctx, op, req, &res); err != nil {
			return nil, err
		}
	}
	return res, res.Err()
}

func (h *handler) dockerJSON(ctx context.Context, path string, query url.Values, out any) error {
	res, err := h.dockerDo(ctx, docker.Request{Method: "GET", Path: path, Query: query})
	if err != nil {
		return err
	}
	return json.Unmarshal(res.Body, out)
}

func dockerErr(w http.ResponseWriter, err error) {
	var ae *docker.APIError
	switch {
	case errors.As(err, &ae):
		status := ae.Status
		if status >= 500 {
			status = http.StatusBadGateway
		}
		writeJSON(w, status, map[string]string{"error": ae.Message})
	case errors.Is(err, docker.ErrNotRunning):
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": err.Error(), "code": "docker_down"})
	default:
		sysErr(w, err)
	}
}

// dockerInfo: GET /api/docker -> is Docker there, running, may we use it, how.
func (h *handler) dockerInfo(w http.ResponseWriter, r *http.Request) {
	out := map[string]any{"installed": docker.Present(), "running": docker.Installed()}
	if !docker.Installed() {
		// no socket: not installed, or installed and stopped (no socket activation)
		writeJSON(w, http.StatusOK, out)
		return
	}
	if h.directDocker(r.Context()) {
		out["access"] = "direct"
	} else {
		out["access"] = "admin"
	}
	var v struct{ Version, APIVersion string }
	if err := h.dockerJSON(r.Context(), "/version", nil, &v); err != nil {
		if errors.Is(err, errAdminRequired) {
			out["locked"] = true
		} else if errors.Is(err, docker.ErrNotRunning) || strings.Contains(err.Error(), docker.ErrNotRunning.Error()) {
			// a socket left behind, nobody answering
			out["running"] = false
		} else {
			out["error"] = err.Error()
		}
	} else {
		out["version"] = v.Version
	}
	writeJSON(w, http.StatusOK, out)
}

type containerPort struct {
	IP      string `json:"ip,omitempty"`
	Private int    `json:"private"`
	Public  int    `json:"public,omitempty"`
	Type    string `json:"type"`
}

type containerItem struct {
	ID         string          `json:"id"`
	Name       string          `json:"name"`
	Image      string          `json:"image"`
	ImageID    string          `json:"imageId"`
	Command    string          `json:"command"`
	Created    int64           `json:"created"` // Unix ms
	State      string          `json:"state"`   // running, exited, paused, restarting, created, dead
	Status     string          `json:"status"`  // "Up 2 hours (healthy)"
	Health     string          `json:"health,omitempty"`
	Ports      []containerPort `json:"ports"`
	Project    string          `json:"project,omitempty"`
	Service    string          `json:"service,omitempty"`
	WorkingDir string          `json:"workingDir,omitempty"`
	// the project's compose files, comma-separated
	ConfigFiles string `json:"configFiles,omitempty"`
	// stopped on an error, rather than by someone (only in the full list)
	Failed bool `json:"failed,omitempty"`
}

// looksLikeImageID: what `docker ps` shows instead of the name once the tag moved
var looksLikeImageID = regexp.MustCompile(`^(sha256:)?[0-9a-f]{12,64}$`)

func (h *handler) listContainers(ctx context.Context, filters map[string][]string) ([]containerItem, error) {
	q := url.Values{"all": {"1"}}
	if filters != nil {
		b, _ := json.Marshal(filters)
		q.Set("filters", string(b))
	}
	var raw []struct {
		ID      string `json:"Id"`
		Names   []string
		Image   string
		ImageID string
		Command string
		Created int64
		State   string
		Status  string
		Labels  map[string]string
		Ports   []struct {
			IP          string
			PrivatePort int
			PublicPort  int
			Type        string
		}
	}
	if err := h.dockerJSON(ctx, "/containers/json", q, &raw); err != nil {
		return nil, err
	}
	list := make([]containerItem, 0, len(raw))
	for _, c := range raw {
		it := containerItem{
			ID: c.ID, Image: c.Image, ImageID: c.ImageID, Command: c.Command, Created: c.Created * 1000,
			State: c.State, Status: c.Status, Ports: []containerPort{},
			Project: c.Labels["com.docker.compose.project"], Service: c.Labels["com.docker.compose.service"],
			WorkingDir:  c.Labels["com.docker.compose.project.working_dir"],
			ConfigFiles: c.Labels["com.docker.compose.project.config_files"],
		}
		if len(c.Names) > 0 {
			it.Name = strings.TrimPrefix(c.Names[0], "/")
		}
		if looksLikeImageID.MatchString(it.Image) {
			// the name it was made from
			var in struct{ Config struct{ Image string } }
			if h.dockerJSON(ctx, "/containers/"+c.ID+"/json", nil, &in) == nil && in.Config.Image != "" {
				it.Image = in.Config.Image
			}
		}
		for _, hs := range []string{"unhealthy", "healthy", "health: starting"} {
			if strings.Contains(c.Status, "("+hs+")") {
				it.Health = strings.TrimPrefix(hs, "health: ")
				break
			}
		}
		seen := map[string]bool{} // the same port on IPv4 and IPv6
		for _, p := range c.Ports {
			key := strconv.Itoa(p.PrivatePort) + "/" + p.Type + ">" + strconv.Itoa(p.PublicPort)
			if seen[key] {
				continue
			}
			seen[key] = true
			it.Ports = append(it.Ports, containerPort{IP: p.IP, Private: p.PrivatePort, Public: p.PublicPort, Type: p.Type})
		}
		sort.Slice(it.Ports, func(i, j int) bool { return it.Ports[i].Private < it.Ports[j].Private })
		list = append(list, it)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Name < list[j].Name })
	return list, nil
}

func (h *handler) containers(w http.ResponseWriter, r *http.Request) {
	list, err := h.listContainers(r.Context(), nil)
	if err != nil {
		dockerErr(w, err)
		return
	}
	for i, c := range list {
		if !docker.MayHaveFailed(c.Status) {
			continue
		}
		var e docker.Exit
		if h.dockerJSON(r.Context(), "/containers/"+c.ID+"/json", nil, &e) == nil {
			list[i].Failed = e.Failed()
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"containers": list})
}

var containerRefRe = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$`)

func containerRef(r *http.Request) (string, error) {
	id := r.PathValue("id")
	if !containerRefRe.MatchString(id) {
		return "", badRequest("invalid container")
	}
	return id, nil
}

// container: GET /api/docker/containers/{id} -> its details.
func (h *handler) container(w http.ResponseWriter, r *http.Request) {
	id, err := containerRef(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	var c struct {
		ID           string `json:"Id"`
		Name         string
		Created      string
		Image        string
		RestartCount int
		State        struct {
			Status     string
			StartedAt  string
			FinishedAt string
			ExitCode   int
			Error      string
			Health     *struct{ Status string }
		}
		Config struct {
			Image      string
			Cmd        []string
			Entrypoint []string
			Env        []string
			Labels     map[string]string
			Tty        bool
			WorkingDir string
			User       string
		}
		HostConfig struct {
			RestartPolicy struct{ Name string }
		}
		Mounts []struct {
			Type        string
			Name        string
			Source      string
			Destination string
			RW          bool
		}
		NetworkSettings struct {
			Networks map[string]struct{ IPAddress string }
		}
	}
	if err := h.dockerJSON(r.Context(), "/containers/"+id+"/json", nil, &c); err != nil {
		dockerErr(w, err)
		return
	}
	type mount struct {
		Type        string `json:"type"`
		Name        string `json:"name,omitempty"`
		Source      string `json:"source"`
		Destination string `json:"destination"`
		ReadOnly    bool   `json:"readOnly"`
	}
	type network struct {
		Name string `json:"name"`
		IP   string `json:"ip,omitempty"`
	}
	out := map[string]any{
		"id": c.ID, "name": strings.TrimPrefix(c.Name, "/"), "image": c.Config.Image, "imageId": c.Image,
		"created": isoMs(c.Created), "startedAt": isoMs(c.State.StartedAt), "finishedAt": isoMs(c.State.FinishedAt),
		"state": c.State.Status, "exitCode": c.State.ExitCode, "error": c.State.Error, "restartCount": c.RestartCount,
		"restartPolicy": c.HostConfig.RestartPolicy.Name, "cmd": c.Config.Cmd, "entrypoint": c.Config.Entrypoint,
		"env": c.Config.Env, "labels": c.Config.Labels, "tty": c.Config.Tty, "workingDir": c.Config.WorkingDir, "user": c.Config.User,
	}
	if c.State.Health != nil {
		out["health"] = c.State.Health.Status
	}
	var kept []docker.Image
	if h.dockerJSON(r.Context(), "/images/json", docker.PreviousQuery(), &kept) == nil {
		if p := docker.FindPrevious(kept, strings.TrimPrefix(c.Name, "/"), c.Config.Image, c.Image); p != nil {
			out["previous"] = p
		}
	}
	mounts := []mount{}
	for _, m := range c.Mounts {
		mounts = append(mounts, mount{m.Type, m.Name, m.Source, m.Destination, !m.RW})
	}
	out["mounts"] = mounts
	nets := []network{}
	for name, n := range c.NetworkSettings.Networks {
		nets = append(nets, network{name, n.IPAddress})
	}
	sort.Slice(nets, func(i, j int) bool { return nets[i].Name < nets[j].Name })
	out["networks"] = nets
	writeJSON(w, http.StatusOK, out)
}

// isoMs: Docker's RFC 3339 times, as Unix ms (0 for "never").
func isoMs(s string) int64 {
	t, err := time.Parse(time.RFC3339Nano, s)
	if err != nil || t.Year() < 2000 {
		return 0
	}
	return t.UnixMilli()
}

var containerActions = map[string]bool{"start": true, "stop": true, "restart": true, "kill": true, "pause": true, "unpause": true}

func (h *handler) containerAction(ctx context.Context, id, action string) error {
	q := url.Values{}
	if action == "stop" || action == "restart" {
		q.Set("t", "10") // seconds before it's killed
	}
	_, err := h.dockerDo(ctx, docker.Request{Method: "POST", Path: "/containers/" + id + "/" + action, Query: q})
	var ae *docker.APIError
	if errors.As(err, &ae) && ae.Status == http.StatusNotModified {
		return nil // already in that state
	}
	return err
}

func (h *handler) containerActionHandler(w http.ResponseWriter, r *http.Request) {
	id, err := containerRef(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	action := r.PathValue("action")
	if !containerActions[action] {
		writeErr(w, badRequest("unknown action"))
		return
	}
	if err := h.containerAction(r.Context(), id, action); err != nil {
		dockerErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// removeContainer: DELETE /api/docker/containers/{id}?volumes=1 (forced: a
// running container is stopped first)
// updateContainer: POST /api/docker/containers/{id}/update -> pulls its image
// and makes it again with the same settings (one of a Compose project too).
func (h *handler) updateContainer(w http.ResponseWriter, r *http.Request) {
	h.remakeContainer(w, r, "docker-update", docker.Update)
}

// rollbackContainer: POST /api/docker/containers/{id}/rollback -> makes it
// again from the image it ran before its update (Compose containers too).
func (h *handler) rollbackContainer(w http.ResponseWriter, r *http.Request) {
	h.remakeContainer(w, r, "docker-rollback", docker.Rollback)
}

func (h *handler) remakeContainer(w http.ResponseWriter, r *http.Request, op string, do func(context.Context, string) (docker.UpdateResult, error)) {
	id, err := containerRef(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	// once started, it goes to the end even if the page goes away
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 30*time.Minute)
	defer cancel()
	var res docker.UpdateResult
	if h.directDocker(ctx) {
		res, err = do(ctx, id)
	} else {
		err = h.adminCall(ctx, op, map[string]string{"id": id}, &res)
	}
	if err != nil {
		if names, ok := strings.CutPrefix(err.Error(), docker.SharedNetwork); ok {
			err = badCode("shared_network", err.Error(), "names", names)
		}
		dockerErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (h *handler) removeContainer(w http.ResponseWriter, r *http.Request) {
	id, err := containerRef(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	q := url.Values{"force": {"1"}}
	if r.URL.Query().Get("volumes") == "1" {
		q.Set("v", "1")
	}
	if _, err := h.dockerDo(r.Context(), docker.Request{Method: "DELETE", Path: "/containers/" + id, Query: q}); err != nil {
		dockerErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// projectAction: POST /api/docker/projects/{name}/{action} -> every container
// of a Compose project: start, stop, restart, remove.
func (h *handler) projectAction(w http.ResponseWriter, r *http.Request) {
	name, action := r.PathValue("name"), r.PathValue("action")
	if !containerRefRe.MatchString(name) {
		writeErr(w, badRequest("invalid project"))
		return
	}
	if action != "start" && action != "stop" && action != "restart" && action != "remove" {
		writeErr(w, badRequest("unknown action"))
		return
	}
	list, err := h.listContainers(r.Context(), map[string][]string{"label": {"com.docker.compose.project=" + name}})
	if err != nil {
		dockerErr(w, err)
		return
	}
	if len(list) == 0 {
		writeErr(w, httpError{status: http.StatusNotFound, msg: "no container in project " + name})
		return
	}
	var (
		wg   sync.WaitGroup
		mu   sync.Mutex
		errs []string
	)
	for _, c := range list {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var err error
			if action == "remove" {
				_, err = h.dockerDo(r.Context(), docker.Request{Method: "DELETE", Path: "/containers/" + c.ID, Query: url.Values{"force": {"1"}}})
			} else {
				err = h.containerAction(r.Context(), c.ID, action)
			}
			if err != nil {
				mu.Lock()
				errs = append(errs, c.Name+": "+err.Error())
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if len(errs) > 0 {
		sort.Strings(errs)
		writeErr(w, httpError{status: http.StatusBadGateway, msg: strings.Join(errs, "; ")})
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type containerStats struct {
	CPU      float64 `json:"cpu"` // percent of one CPU
	Mem      uint64  `json:"mem"`
	MemLimit uint64  `json:"memLimit"`
	Rx       uint64  `json:"rx"`
	Tx       uint64  `json:"tx"`
}

// stats: GET /api/docker/stats -> CPU, memory and network of the running containers.
func (h *handler) dockerStats(w http.ResponseWriter, r *http.Request) {
	list, err := h.listContainers(r.Context(), map[string][]string{"status": {"running"}})
	if err != nil {
		dockerErr(w, err)
		return
	}
	out := map[string]containerStats{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	sem := make(chan struct{}, 8)
	for _, c := range list {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			// stream=false: two samples a second apart, so CPU use is known
			res, err := h.dockerDo(r.Context(), docker.Request{Method: "GET", Path: "/containers/" + c.ID + "/stats", Query: url.Values{"stream": {"false"}}})
			if err != nil {
				return
			}
			if s, ok := parseStats(res.Body); ok {
				mu.Lock()
				out[c.ID] = s
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	writeJSON(w, http.StatusOK, map[string]any{"stats": out})
}

func parseStats(b []byte) (containerStats, bool) {
	var s struct {
		CPUStats    cpuSample `json:"cpu_stats"`
		PreCPUStats cpuSample `json:"precpu_stats"`
		MemoryStats struct {
			Usage uint64            `json:"usage"`
			Limit uint64            `json:"limit"`
			Stats map[string]uint64 `json:"stats"`
		} `json:"memory_stats"`
		Networks map[string]struct {
			RxBytes uint64 `json:"rx_bytes"`
			TxBytes uint64 `json:"tx_bytes"`
		} `json:"networks"`
	}
	if json.Unmarshal(b, &s) != nil {
		return containerStats{}, false
	}
	var out containerStats
	cpuDelta := float64(s.CPUStats.Usage.Total) - float64(s.PreCPUStats.Usage.Total)
	sysDelta := float64(s.CPUStats.System) - float64(s.PreCPUStats.System)
	cpus := float64(s.CPUStats.Online)
	if cpus == 0 {
		cpus = 1
	}
	if cpuDelta > 0 && sysDelta > 0 {
		out.CPU = cpuDelta / sysDelta * cpus * 100
	}
	// what `docker stats` shows: without the page cache that can be dropped
	out.Mem = s.MemoryStats.Usage
	for _, k := range []string{"inactive_file", "total_inactive_file"} {
		if v, ok := s.MemoryStats.Stats[k]; ok && v < out.Mem {
			out.Mem -= v
			break
		}
	}
	out.MemLimit = s.MemoryStats.Limit
	for _, n := range s.Networks {
		out.Rx += n.RxBytes
		out.Tx += n.TxBytes
	}
	return out, true
}

type cpuSample struct {
	Usage struct {
		Total uint64 `json:"total_usage"`
	} `json:"cpu_usage"`
	System uint64 `json:"system_cpu_usage"`
	Online int    `json:"online_cpus"`
}

type logLine struct {
	T       int64  `json:"t"` // Unix ms
	Err     bool   `json:"err,omitempty"`
	Text    string `json:"text"`
	Service string `json:"service,omitempty"` // in a project's logs
}

// containerLogs: GET /api/docker/containers/{id}/logs?after=<cursor>&tail=N
// -> the last lines, or those after the cursor, and the new cursor.
func (h *handler) containerLogs(w http.ResponseWriter, r *http.Request) {
	id, err := containerRef(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	q, afterT, err := logsQuery(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	res, err := h.dockerDo(r.Context(), docker.Request{Method: "GET", Path: "/containers/" + id + "/logs", Query: q})
	if err != nil {
		dockerErr(w, err)
		return
	}
	lines, cursor := parseLogs(res.Body, afterT)
	if cursor == "" {
		cursor = r.URL.Query().Get("after")
	}
	writeJSON(w, http.StatusOK, map[string]any{"lines": lines, "cursor": cursor})
}

// logsQuery: the Engine's query for ?after=<cursor> (the last line's
// timestamp, RFC 3339) or ?tail=N.
func logsQuery(r *http.Request) (url.Values, time.Time, error) {
	q := url.Values{"stdout": {"1"}, "stderr": {"1"}, "timestamps": {"1"}}
	var afterT time.Time
	if after := r.URL.Query().Get("after"); after != "" {
		var err error
		if afterT, err = time.Parse(time.RFC3339Nano, after); err != nil {
			return nil, afterT, badRequest("invalid cursor")
		}
		q.Set("since", fmt.Sprintf("%d.%09d", afterT.Unix(), afterT.Nanosecond()))
	} else {
		q.Set("tail", strconv.Itoa(logsTail(r)))
	}
	return q, afterT, nil
}

func logsTail(r *http.Request) int {
	if n, err := strconv.Atoi(r.URL.Query().Get("tail")); err == nil && n > 0 && n <= 5000 {
		return n
	}
	return 500
}

// projectLogs: GET /api/docker/projects/{name}/logs?after=&tail= -> the
// lines of all its containers, in time order, each with its service. The
// tail is per container, so a chatty service doesn't push the others out.
func (h *handler) projectLogs(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if !docker.ValidProjectName(name) {
		writeErr(w, badCode("bad_project_name", "invalid project name"))
		return
	}
	q, afterT, err := logsQuery(r)
	if err != nil {
		writeErr(w, err)
		return
	}
	list, err := h.listContainers(r.Context(), map[string][]string{"label": {"com.docker.compose.project=" + name}})
	if err != nil {
		dockerErr(w, err)
		return
	}
	all := []logLine{}
	cursor := r.URL.Query().Get("after")
	last := afterT
	// the containers are read one after the other: what is newer than this
	// waits for the next time, or the cursor would pass lines not read yet
	until := time.Now()
	for _, c := range list {
		res, err := h.dockerDo(r.Context(), docker.Request{Method: "GET", Path: "/containers/" + c.ID + "/logs", Query: q})
		if err != nil {
			continue // removed meanwhile
		}
		lines, cur := parseLogsUntil(res.Body, afterT, until)
		service := c.Service
		if service == "" {
			service = c.Name
		}
		for i := range lines {
			lines[i].Service = service
		}
		all = append(all, lines...)
		if t, err := time.Parse(time.RFC3339Nano, cur); err == nil && t.After(last) {
			last, cursor = t, cur
		}
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].T < all[j].T })
	writeJSON(w, http.StatusOK, map[string]any{"lines": all, "cursor": cursor})
}

// parseLogs reads Docker's log stream: frames with an 8-byte header (stream,
// size) when the container has no TTY, plain text when it has one. Each line
// starts with its timestamp; lines not after `after` are dropped.
func parseLogs(b []byte, after time.Time) ([]logLine, string) {
	return parseLogsUntil(b, after, time.Time{})
}

func parseLogsUntil(b []byte, after, until time.Time) ([]logLine, string) {
	type chunk struct {
		err  bool
		data []byte
	}
	var chunks []chunk
	if len(b) >= 8 && b[0] <= 2 && b[1] == 0 && b[2] == 0 && b[3] == 0 {
		for len(b) >= 8 {
			n := int(binary.BigEndian.Uint32(b[4:8]))
			if 8+n > len(b) {
				n = len(b) - 8
			}
			chunks = append(chunks, chunk{b[0] == 2, b[8 : 8+n]})
			b = b[8+n:]
		}
	} else {
		chunks = []chunk{{false, b}}
	}
	lines := []logLine{}
	cursor := ""
	for _, c := range chunks {
		sc := bufio.NewScanner(bytes.NewReader(c.data))
		sc.Buffer(make([]byte, 64<<10), 4<<20)
		for sc.Scan() {
			ts, text, _ := strings.Cut(sc.Text(), " ")
			t, err := time.Parse(time.RFC3339Nano, ts)
			if err != nil {
				continue
			}
			if !after.IsZero() && !t.After(after) || !until.IsZero() && t.After(until) {
				continue
			}
			lines = append(lines, logLine{T: t.UnixMilli(), Err: c.err, Text: strings.TrimRight(text, "\r")})
			cursor = ts
		}
	}
	return lines, cursor
}

type imageItem struct {
	ID         string   `json:"id"`
	Tags       []string `json:"tags"`
	Size       int64    `json:"size"`
	Created    int64    `json:"created"` // Unix ms
	Containers int      `json:"containers"`
	// KeptFor: the containers that can go back to it
	KeptFor []string `json:"keptFor,omitempty"`
}

func (h *handler) images(w http.ResponseWriter, r *http.Request) {
	var raw []struct {
		ID          string `json:"Id"`
		RepoTags    []string
		RepoDigests []string
		Created     int64
		Size        int64
	}
	if err := h.dockerJSON(r.Context(), "/images/json", nil, &raw); err != nil {
		dockerErr(w, err)
		return
	}
	cs, err := h.listContainers(r.Context(), nil)
	if err != nil {
		dockerErr(w, err)
		return
	}
	used := map[string]int{}
	runs := map[string]string{} // container -> image
	for _, c := range cs {
		used[c.ImageID]++
		runs[c.Name] = c.ImageID
	}
	list := make([]imageItem, 0, len(raw))
	for _, im := range raw {
		tags := []string{}
		var keptFor []string
		for _, t := range im.RepoTags {
			if name, ok := docker.PreviousOf(t); ok {
				if runs[name] != im.ID && !slices.Contains(keptFor, name) {
					keptFor = append(keptFor, name)
				}
			} else if t != "<none>:<none>" {
				tags = append(tags, t)
			}
		}
		if len(tags) == 0 && len(im.RepoDigests) > 0 {
			for _, d := range im.RepoDigests {
				if name, _, ok := strings.Cut(d, "@"); ok && name != docker.PreviousRepo {
					tags = append(tags, name+":<none>")
					break
				}
			}
		}
		list = append(list, imageItem{ID: im.ID, Tags: tags, Size: im.Size, Created: im.Created * 1000, Containers: used[im.ID], KeptFor: keptFor})
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Created > list[j].Created })
	writeJSON(w, http.StatusOK, map[string]any{"images": list})
}

var imageIDRe = regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)

func (h *handler) removeImage(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !imageIDRe.MatchString(id) {
		writeErr(w, badRequest("invalid image"))
		return
	}
	q := url.Values{}
	if r.URL.Query().Get("force") == "1" {
		q.Set("force", "1")
	}
	if _, err := h.dockerDo(r.Context(), docker.Request{Method: "DELETE", Path: "/images/" + id, Query: q}); err != nil {
		dockerErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// prune: POST /api/docker/prune/{kind} -> remove what nothing uses: stopped
// containers, images (unused ones; only untagged without all=1), volumes
// (unused ones; only anonymous without all=1).
func (h *handler) dockerPrune(w http.ResponseWriter, r *http.Request) {
	kind := r.PathValue("kind")
	if kind != "containers" && kind != "images" && kind != "volumes" {
		writeErr(w, badRequest("unknown kind"))
		return
	}
	q := url.Values{}
	if r.URL.Query().Get("all") == "1" {
		switch kind {
		case "images":
			q.Set("filters", `{"dangling":["false"]}`)
		case "volumes":
			q.Set("filters", `{"all":["true"]}`)
		}
	}
	res, err := h.dockerDo(r.Context(), docker.Request{Method: "POST", Path: "/" + kind + "/prune", Query: q})
	if err != nil {
		dockerErr(w, err)
		return
	}
	var p struct {
		ContainersDeleted []string
		ImagesDeleted     []json.RawMessage
		VolumesDeleted    []string
		SpaceReclaimed    int64
	}
	json.Unmarshal(res.Body, &p)
	writeJSON(w, http.StatusOK, map[string]any{
		"removed": len(p.ContainersDeleted) + len(p.ImagesDeleted) + len(p.VolumesDeleted),
		"space":   p.SpaceReclaimed,
	})
}

var validImageRef = docker.ValidImageRef

// pullImage: POST /api/docker/images/pull {"image": "nginx:alpine"} -> starts
// pulling; GET /api/docker/pulls says how it goes.
func (h *handler) pullImage(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Image string `json:"image"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body); err != nil {
		writeErr(w, badRequest("invalid JSON"))
		return
	}
	ref := strings.TrimSpace(body.Image)
	if !validImageRef(ref) {
		writeErr(w, badCode("bad_image_name", "invalid image name: try nginx, nginx:alpine or ghcr.io/owner/app:tag"))
		return
	}
	// administrative access is needed now, not when the pull is under way
	if !h.directDocker(r.Context()) && h.admin.current() == nil && os.Geteuid() != 0 {
		sysErr(w, errAdminRequired)
		return
	}
	p := &imagePull{Image: ref, Running: true, Started: time.Now().UnixMilli()}
	h.docker.mu.Lock()
	for _, o := range h.docker.pulls {
		if o.Image == ref && o.Running {
			h.docker.mu.Unlock()
			writeErr(w, httpError{status: http.StatusConflict, msg: ref + " is already being pulled"})
			return
		}
	}
	h.docker.pulls = append(h.docker.pulls, p)
	if len(h.docker.pulls) > 20 {
		h.docker.pulls = h.docker.pulls[len(h.docker.pulls)-20:]
	}
	view := *p // before the pull changes it
	h.docker.mu.Unlock()
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
		defer cancel()
		res, err := h.dockerDo(ctx, docker.Request{Method: "POST", Path: "/images/create", Query: docker.PullQuery(ref)})
		msg := ""
		if err != nil {
			msg = err.Error()
		} else {
			msg = docker.PullError(res.Body)
		}
		h.docker.mu.Lock()
		p.Running, p.Error, p.Finished = false, msg, time.Now().UnixMilli()
		h.docker.mu.Unlock()
	}()
	writeJSON(w, http.StatusAccepted, view)
}

func (h *handler) pulls(w http.ResponseWriter, r *http.Request) {
	h.docker.mu.Lock()
	out := make([]imagePull, len(h.docker.pulls))
	for i, p := range h.docker.pulls {
		out[i] = *p
	}
	h.docker.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"pulls": out})
}

type volumeItem struct {
	Name       string `json:"name"`
	Driver     string `json:"driver"`
	Mountpoint string `json:"mountpoint"`
	Created    int64  `json:"created"`
	Size       int64  `json:"size"` // -1: unknown
	Containers int    `json:"containers"`
	Project    string `json:"project,omitempty"`
	Anonymous  bool   `json:"anonymous"`
}

// volumes: GET /api/docker/volumes (with their size: Docker measures it, which
// can take a moment on a big server)
func (h *handler) volumes(w http.ResponseWriter, r *http.Request) {
	var df struct {
		Volumes []struct {
			Name       string
			Driver     string
			Mountpoint string
			CreatedAt  string
			Labels     map[string]string
			UsageData  *struct{ Size, RefCount int64 }
		}
	}
	if err := h.dockerJSON(r.Context(), "/system/df", url.Values{"type": {"volume"}}, &df); err != nil {
		dockerErr(w, err)
		return
	}
	list := make([]volumeItem, 0, len(df.Volumes))
	for _, v := range df.Volumes {
		it := volumeItem{
			Name: v.Name, Driver: v.Driver, Mountpoint: v.Mountpoint, Created: isoMs(v.CreatedAt), Size: -1,
			Project: v.Labels["com.docker.compose.project"], Anonymous: v.Labels["com.docker.volume.anonymous"] != "" || anonymousVolume(v.Name, v.Labels),
		}
		if v.UsageData != nil {
			it.Size, it.Containers = v.UsageData.Size, int(v.UsageData.RefCount)
		}
		list = append(list, it)
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Name < list[j].Name })
	writeJSON(w, http.StatusOK, map[string]any{"volumes": list})
}

var hexName = regexp.MustCompile(`^[a-f0-9]{64}$`)

// an anonymous volume has a random name and no label of its own
func anonymousVolume(name string, labels map[string]string) bool {
	return hexName.MatchString(name) && len(labels) <= 1
}

func (h *handler) removeVolume(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	if !containerRefRe.MatchString(name) {
		writeErr(w, badRequest("invalid volume"))
		return
	}
	if _, err := h.dockerDo(r.Context(), docker.Request{Method: "DELETE", Path: "/volumes/" + name}); err != nil {
		dockerErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
