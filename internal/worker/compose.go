package worker

// Compose projects and new containers, for the Containers app. With the
// docker group, the worker runs docker compose itself; otherwise the job runs
// as root in a transient systemd unit (through the administrative helper),
// where it goes on when the page is closed.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"

	"desktop-ultra/internal/docker"
	"desktop-ultra/internal/sysmgr"
)

type composeJobView struct {
	Project  string   `json:"project"`
	Action   string   `json:"action"`
	Running  bool     `json:"running"`
	Success  bool     `json:"success"`
	ExitCode int      `json:"exitCode"`
	Started  int64    `json:"started"`
	Finished int64    `json:"finished,omitempty"`
	Lines    []string `json:"lines"`
	Since    int      `json:"since"`
	Total    int      `json:"total"`
}

type composeJob struct {
	composeJobView
	admin bool         // runs as root, in its systemd unit
	mu    sync.Mutex   // lines, while it runs here
	all   []string     // every line (run here)
	part  bytes.Buffer // the line being written
}

func (j *composeJob) Write(b []byte) (int, error) {
	j.mu.Lock()
	defer j.mu.Unlock()
	j.part.Write(b)
	for {
		line, err := j.part.ReadString('\n')
		if err != nil {
			j.part.Reset()
			j.part.WriteString(line)
			break
		}
		if l := strings.TrimRight(line, "\r\n"); strings.TrimSpace(l) != "" && len(j.all) < 20000 {
			j.all = append(j.all, l)
		}
	}
	return len(b), nil
}

type composeBody struct {
	Project docker.ComposeProject `json:"project"`
	Content *string               `json:"content,omitempty"` // validate: the file as it would be saved
}

func readComposeBody(w http.ResponseWriter, r *http.Request) (*composeBody, error) {
	var b composeBody
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20)).Decode(&b); err != nil {
		return nil, badRequest("invalid JSON")
	}
	if err := b.Project.Check(); err != nil {
		return nil, badRequest(err.Error())
	}
	return &b, nil
}

// composeValidate: POST /api/docker/compose/validate {project, content?} ->
// {ok, error?, warnings?}: docker compose config, as this account (the file
// isn't run, the daemon isn't asked).
func (h *handler) composeValidate(w http.ResponseWriter, r *http.Request) {
	b, err := readComposeBody(w, r)
	if err != nil {
		writeErr(w, err)
		return
	}
	file := b.Project.File
	if b.Content != nil {
		file = "-"
	}
	ctx, cancel := context.WithTimeout(r.Context(), 30*time.Second)
	defer cancel()
	argv := docker.ComposeArgv(b.Project, file, "config", "--quiet")
	cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
	cmd.Dir = b.Project.Dir
	if b.Content != nil {
		cmd.Stdin = strings.NewReader(*b.Content)
	}
	var out bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &out
	err = cmd.Run()
	msg := strings.TrimSpace(out.String())
	if errors.Is(err, exec.ErrNotFound) {
		writeErr(w, httpError{status: http.StatusServiceUnavailable, msg: "the docker command isn't installed", code: "no_docker_cli"})
		return
	}
	if err != nil {
		if msg == "" {
			msg = err.Error()
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": false, "error": msg})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "warnings": msg})
}

// composeAction: POST /api/docker/compose/{action} {project} -> starts the
// job; GET /api/docker/compose/job says how it goes.
func (h *handler) composeAction(w http.ResponseWriter, r *http.Request) {
	action := r.PathValue("action")
	args, ok := docker.ComposeActions[action]
	if !ok {
		writeErr(w, badRequest("unknown action"))
		return
	}
	b, err := readComposeBody(w, r)
	if err != nil {
		writeErr(w, err)
		return
	}
	p := b.Project
	if _, err := os.Stat(p.File); errors.Is(err, os.ErrNotExist) {
		writeErr(w, badCode("no_compose_file", "there's no "+p.File, "file", p.File))
		return
	}
	h.docker.mu.Lock()
	if h.docker.compose == nil {
		h.docker.compose = map[string]*composeJob{}
	}
	if j := h.docker.compose[p.Name]; j != nil && j.Running && !j.admin {
		h.docker.mu.Unlock()
		writeErr(w, httpError{status: http.StatusConflict, msg: p.Name + " is busy with another job"})
		return
	}
	h.docker.mu.Unlock()

	job := &composeJob{composeJobView: composeJobView{Project: p.Name, Action: action, Running: true, Started: time.Now().UnixMilli(), Lines: []string{}}}
	if !h.directDocker(r.Context()) {
		job.admin = true
		if err := h.adminCall(r.Context(), "compose-job", map[string]any{"project": p, "action": action}, nil); err != nil {
			sysErr(w, err)
			return
		}
		h.docker.mu.Lock()
		h.docker.compose[p.Name] = job
		h.docker.mu.Unlock()
		writeJSON(w, http.StatusAccepted, job.composeJobView)
		return
	}
	h.docker.mu.Lock()
	if j := h.docker.compose[p.Name]; j != nil && j.Running && !j.admin {
		h.docker.mu.Unlock()
		writeErr(w, httpError{status: http.StatusConflict, msg: p.Name + " is busy with another job"})
		return
	}
	h.docker.compose[p.Name] = job
	view := job.composeJobView // before the job changes it
	h.docker.mu.Unlock()
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Minute)
		defer cancel()
		if docker.ComposeChanges[action] {
			docker.KeepProject(ctx, p.Name)
		}
		argv := docker.ComposeArgv(p, p.File, args...)
		cmd := exec.CommandContext(ctx, argv[0], argv[1:]...)
		cmd.Dir = p.Dir
		cmd.Stdout, cmd.Stderr = job, job
		err := cmd.Run()
		job.Write([]byte("\n"))
		h.docker.mu.Lock()
		defer h.docker.mu.Unlock()
		job.Running, job.Finished = false, time.Now().UnixMilli()
		if cmd.ProcessState != nil {
			job.ExitCode = cmd.ProcessState.ExitCode()
		} else {
			job.ExitCode = -1
			job.Write([]byte(err.Error() + "\n"))
		}
		job.Success = err == nil
	}()
	writeJSON(w, http.StatusAccepted, view)
}

// composeJobStatus: GET /api/docker/compose/job?project=&since= -> the
// project's last job (null when none), with its output from line since.
func (h *handler) composeJobStatus(w http.ResponseWriter, r *http.Request) {
	name := r.URL.Query().Get("project")
	if !docker.ValidProjectName(name) {
		writeErr(w, badCode("bad_project_name", "invalid project name"))
		return
	}
	since, _ := strconv.Atoi(r.URL.Query().Get("since"))
	h.docker.mu.Lock()
	job := h.docker.compose[name]
	h.docker.mu.Unlock()
	if job == nil && h.directDocker(r.Context()) {
		writeJSON(w, http.StatusOK, map[string]any{"job": nil})
		return
	}
	if job == nil || job.admin {
		// as root: its systemd unit (also a job started before this session)
		if h.admin.current() == nil && os.Geteuid() != 0 {
			var known *composeJobView // locked: what we know
			if job != nil {
				v := job.composeJobView
				known = &v
			}
			writeJSON(w, http.StatusOK, map[string]any{"job": known})
			return
		}
		var u *sysmgr.UnitJob
		if err := h.adminCall(r.Context(), "compose-job-status", map[string]any{"project": name, "since": since}, &u); err != nil {
			sysErr(w, err)
			return
		}
		if u == nil {
			writeJSON(w, http.StatusOK, map[string]any{"job": nil})
			return
		}
		out := composeJobView{
			Project: name, Action: unitAction(u.Description), Running: u.Running, Success: u.Success, ExitCode: u.ExitCode,
			Started: u.Started, Finished: u.Finished, Lines: u.Lines, Since: u.Since, Total: u.Total,
		}
		writeJSON(w, http.StatusOK, map[string]any{"job": out})
		return
	}
	h.docker.mu.Lock()
	job.mu.Lock()
	out := composeJobView{
		Project: job.Project, Action: job.Action, Running: job.Running, Success: job.Success, ExitCode: job.ExitCode,
		Started: job.Started, Finished: job.Finished, Total: len(job.all),
	}
	since = min(max(since, 0), len(job.all))
	out.Since = since
	out.Lines = append([]string{}, job.all[since:]...)
	job.mu.Unlock()
	h.docker.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"job": out})
}

// unitAction: "Desktop Ultra: compose up demo" -> "up"
func unitAction(desc string) string {
	f := strings.Fields(desc)
	for i, w := range f {
		if w == "compose" && i+1 < len(f) {
			return f[i+1]
		}
	}
	return ""
}

// runContainer: POST /api/docker/run {image, name, ports, mounts, env,
// restart} -> {id}. 404 {code: "no_image"} when the image must be pulled first.
func (h *handler) runContainer(w http.ResponseWriter, r *http.Request) {
	var spec docker.RunSpec
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&spec); err != nil {
		writeErr(w, badRequest("invalid JSON"))
		return
	}
	if err := spec.Check(); err != nil {
		writeErr(w, badRequest(err.Error()))
		return
	}
	if _, err := h.dockerDo(r.Context(), docker.Request{Method: "GET", Path: "/images/" + spec.Image + "/json"}); err != nil {
		var ae *docker.APIError
		if errors.As(err, &ae) && ae.Status == http.StatusNotFound {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": spec.Image + " isn't on this server yet", "code": "no_image"})
			return
		}
		dockerErr(w, err)
		return
	}
	var res docker.RunResult
	var err error
	if h.directDocker(r.Context()) {
		res, err = docker.RunChecked(r.Context(), spec)
	} else {
		err = h.adminCall(r.Context(), "docker-run", spec, &res)
	}
	if err != nil {
		dockerErr(w, err)
		return
	}
	// a warning: created, not started (a port already taken...)
	writeJSON(w, http.StatusOK, res)
}
