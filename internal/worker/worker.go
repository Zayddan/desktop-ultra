// Package worker implements the per-session API. In production it runs in
// its own process with the logged-in user's uid/gid, so every filesystem
// access and every shell is subject to that user's normal permissions.
package worker

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"desktop-ultra/internal/sysmgr"
)

// Env describes the user the worker serves.
type Env struct {
	User  string
	Home  string
	Shell string
}

// Main is the entry point of "desktop-ultra worker". The listening Unix
// socket is inherited from the daemon as fd 3.
func Main() {
	log.SetPrefix("[worker " + os.Getenv("USER") + "] ")
	setProcName()
	notDumpable()
	ln, err := net.FileListener(os.NewFile(3, "listener"))
	if err != nil {
		log.Fatalf("no listener on fd 3: %v", err)
	}
	env := Env{User: os.Getenv("USER"), Home: os.Getenv("HOME"), Shell: os.Getenv("SHELL")}
	h := newHandler(env)
	srv := &http.Server{Handler: h, ReadHeaderTimeout: 30 * time.Second}

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGTERM, syscall.SIGINT, syscall.SIGHUP)
	go func() {
		<-sig
		h.terms.closeAll()
		h.closeAdmin()
		h.code.stop()
		h.apps.close()
		h.uploads.close()
		srv.Close()
	}()
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
	h.terms.closeAll()
	h.closeAdmin()
	h.code.stop()
	h.apps.close()
	h.uploads.close()
}

func (h *handler) closeAdmin() {
	h.admin.mu.Lock()
	s := h.admin.sess
	h.admin.sess = nil
	h.admin.mu.Unlock()
	if s != nil {
		s.shutdown()
	}
}

// NewHandler returns the worker API handler (used in-process in -dev mode).
func NewHandler(env Env) http.Handler { return newHandler(env) }

type handler struct {
	env     Env
	mux     *http.ServeMux
	terms   *terminals
	admin   adminState
	docker  dockerState
	sampler *sysmgr.Sampler
	code    *codeServer
	apps    *appState
	uploads uploads
}

func newHandler(env Env) *handler {
	h := &handler{env: env, mux: http.NewServeMux(), terms: newTerminals(), sampler: sysmgr.NewSampler(), code: newCodeServer(env.Home), apps: newAppState()}
	go h.watchRevocations()
	h.mux.HandleFunc("POST /internal/park", h.park)
	h.mux.HandleFunc("GET /api/me", h.me)
	h.mux.HandleFunc("GET /api/fs/list", h.fsList)
	h.mux.HandleFunc("GET /api/fs/counts", h.fsCounts)
	h.mux.HandleFunc("GET /api/fs/stat", h.fsStat)
	h.mux.HandleFunc("GET /api/fs/realpath", h.fsRealPath)
	h.mux.HandleFunc("GET /api/fs/download", h.fsDownload)
	h.mux.HandleFunc("GET /api/fs/read", h.fsRead)
	h.mux.HandleFunc("GET /api/fs/raw", h.fsRaw)
	h.mux.HandleFunc("PUT /api/fs/write", h.fsWrite)
	h.mux.HandleFunc("POST /api/fs/upload", h.fsUpload)
	h.mux.HandleFunc("POST /api/fs/uploads", h.uploadBegin)
	h.mux.HandleFunc("POST /api/fs/uploads/{id}/files", h.uploadFiles)
	h.mux.HandleFunc("PUT /api/fs/uploads/{id}/chunk", h.uploadChunk)
	h.mux.HandleFunc("POST /api/fs/uploads/{id}/finish", h.uploadFinish)
	h.mux.HandleFunc("DELETE /api/fs/uploads/{id}", h.uploadDrop)
	h.mux.HandleFunc("POST /api/fs/mkdir", h.fsMkdir)
	h.mux.HandleFunc("POST /api/fs/rename", h.fsRename)
	h.mux.HandleFunc("POST /api/fs/move", h.fsMove)
	h.mux.HandleFunc("POST /api/fs/copy", h.fsCopy)
	h.mux.HandleFunc("POST /api/fs/compress", h.fsCompress)
	h.mux.HandleFunc("POST /api/fs/extract", h.fsExtract)
	h.mux.HandleFunc("POST /api/fs/trash", h.fsTrash)
	h.mux.HandleFunc("POST /api/fs/restore", h.fsRestore)
	h.mux.HandleFunc("POST /api/fs/trash/delete", h.fsTrashDelete)
	h.mux.HandleFunc("POST /api/fs/trash/empty", h.fsTrashEmpty)
	h.mux.HandleFunc("GET /api/fs/trash", h.fsTrashInfo)
	h.mux.HandleFunc("GET /api/fs/search", h.fsSearch)
	h.mux.HandleFunc("GET /api/fs/thumb", h.fsThumb)
	h.mux.HandleFunc("GET /api/prefs/{name}", h.prefGet)
	h.mux.HandleFunc("PUT /api/prefs/{name}", h.prefPut)
	h.mux.HandleFunc("GET /api/drafts/{id}", h.draftGet)
	h.mux.HandleFunc("PUT /api/drafts/{id}", h.draftPut)
	h.mux.HandleFunc("DELETE /api/drafts/{id}", h.draftDelete)
	h.mux.HandleFunc("GET /api/sys/info", h.sysInfo)
	h.mux.HandleFunc("GET /api/sys/services", h.services)
	h.mux.HandleFunc("GET /api/sys/services/{name}", h.service)
	h.mux.HandleFunc("POST /api/sys/services/{name}/{action}", h.serviceAction)
	h.mux.HandleFunc("PUT /api/sys/services/{name}/file", h.unitSave)
	h.mux.HandleFunc("DELETE /api/sys/services/{name}", h.unitDelete)
	h.mux.HandleFunc("GET /api/sys/journal", h.journal)
	h.mux.HandleFunc("GET /api/sys/processes", h.processes)
	h.mux.HandleFunc("GET /api/sys/processes/{pid}", h.process)
	h.mux.HandleFunc("GET /api/sys/temps", h.temps)
	h.mux.HandleFunc("POST /api/sys/processes/{pid}/signal", h.signal)
	h.mux.HandleFunc("GET /api/sys/accounts", h.accounts)
	h.mux.HandleFunc("POST /api/sys/users", h.userCreate)
	h.mux.HandleFunc("PATCH /api/sys/users/{name}", h.userChange)
	h.mux.HandleFunc("DELETE /api/sys/users/{name}", h.userDelete)
	h.mux.HandleFunc("POST /api/sys/groups", h.groupCreate)
	h.mux.HandleFunc("DELETE /api/sys/groups/{name}", h.groupDelete)
	h.mux.HandleFunc("PUT /api/sys/groups/{name}/members", h.groupMembers)
	h.mux.HandleFunc("GET /api/sys/network", h.network)
	h.mux.HandleFunc("POST /api/sys/hostname", h.setHostname)
	h.mux.HandleFunc("POST /api/sys/firewall/rules", h.firewallAdd)
	h.mux.HandleFunc("POST /api/sys/firewall/remove", h.firewallRemove)
	h.mux.HandleFunc("POST /api/sys/firewall/enable", h.firewallEnable)
	h.mux.HandleFunc("GET /api/sys/clock", h.clock)
	h.mux.HandleFunc("GET /api/sys/timezones", h.timeZones)
	h.mux.HandleFunc("POST /api/sys/timezone", h.setTimeZone)
	h.mux.HandleFunc("GET /api/sys/disks", h.disks)
	h.mux.HandleFunc("POST /api/sys/mounts/drive", h.mountDrive)
	h.mux.HandleFunc("POST /api/sys/mounts/share", h.mountShare)
	h.mux.HandleFunc("POST /api/sys/mounts/{action}", h.mountAction)
	h.mux.HandleFunc("GET /api/sys/tasks", h.tasks)
	h.mux.HandleFunc("GET /api/sys/tasks/preview", h.taskPreview)
	h.mux.HandleFunc("POST /api/sys/tasks", h.taskSave)
	h.mux.HandleFunc("POST /api/sys/tasks/cron", h.cronChange)
	h.mux.HandleFunc("POST /api/sys/tasks/{id}/{action}", h.taskAction)
	h.mux.HandleFunc("GET /api/sys/usage", h.usage)
	h.mux.HandleFunc("PUT /api/sys/alerts/webhook", h.alertsWebhook)
	h.mux.HandleFunc("GET /api/sys/alerts/webhook", h.alertWebhookSecrets)
	h.mux.HandleFunc("GET /api/sys/audit", h.auditLog)
	h.mux.HandleFunc("GET /api/sys/ssh-logins", h.sshLogins)
	h.mux.HandleFunc("POST /api/sys/alerts/test", h.alertsTest)
	h.mux.HandleFunc("PUT /api/sys/alerts/rules", h.alertRules)
	h.mux.HandleFunc("GET /api/sys/updates", h.updates)
	h.mux.HandleFunc("GET /api/sys/du-update", h.duUpdate)
	h.mux.HandleFunc("POST /api/sys/du-update", h.startDuUpdate)
	h.mux.HandleFunc("GET /api/sys/packages", h.installedPackages)
	h.mux.HandleFunc("GET /api/sys/packages/search", h.searchPackages)
	h.mux.HandleFunc("POST /api/sys/packages/plan", h.planPackages)
	h.mux.HandleFunc("POST /api/sys/packages/jobs", h.startPackageJob)
	h.mux.HandleFunc("GET /api/sys/packages/job", h.packageJob)
	h.mux.HandleFunc("POST /api/sys/reboot", h.reboot)
	h.mux.HandleFunc("GET /api/docker", h.dockerInfo)
	h.mux.HandleFunc("GET /api/docker/containers", h.containers)
	h.mux.HandleFunc("GET /api/docker/containers/{id}", h.container)
	h.mux.HandleFunc("GET /api/docker/containers/{id}/logs", h.containerLogs)
	h.mux.HandleFunc("POST /api/docker/containers/{id}/{action}", h.containerActionHandler)
	h.mux.HandleFunc("POST /api/docker/containers/{id}/update", h.updateContainer)
	h.mux.HandleFunc("POST /api/docker/containers/{id}/rollback", h.rollbackContainer)
	h.mux.HandleFunc("DELETE /api/docker/containers/{id}", h.removeContainer)
	h.mux.HandleFunc("POST /api/docker/projects/{name}/{action}", h.projectAction)
	h.mux.HandleFunc("GET /api/docker/projects/{name}/logs", h.projectLogs)
	h.mux.HandleFunc("GET /api/docker/updates", h.imageUpdatesGet)
	h.mux.HandleFunc("POST /api/docker/updates", h.imageUpdatesCheck)
	h.mux.HandleFunc("GET /api/docker/stats", h.dockerStats)
	h.mux.HandleFunc("GET /api/docker/images", h.images)
	h.mux.HandleFunc("DELETE /api/docker/images/{id}", h.removeImage)
	h.mux.HandleFunc("POST /api/docker/images/pull", h.pullImage)
	h.mux.HandleFunc("GET /api/docker/pulls", h.pulls)
	h.mux.HandleFunc("GET /api/docker/volumes", h.volumes)
	h.mux.HandleFunc("DELETE /api/docker/volumes/{name}", h.removeVolume)
	h.mux.HandleFunc("GET /api/docker/networks", h.networks)
	h.mux.HandleFunc("POST /api/docker/networks", h.createNetwork)
	h.mux.HandleFunc("DELETE /api/docker/networks/{id}", h.removeNetwork)
	h.mux.HandleFunc("POST /api/docker/networks/{id}/connect", h.linkNetwork(true))
	h.mux.HandleFunc("POST /api/docker/networks/{id}/disconnect", h.linkNetwork(false))
	h.mux.HandleFunc("POST /api/docker/prune/{kind}", h.dockerPrune)
	h.mux.HandleFunc("POST /api/docker/run", h.runContainer)
	h.mux.HandleFunc("POST /api/docker/compose/validate", h.composeValidate)
	h.mux.HandleFunc("POST /api/docker/compose/{action}", h.composeAction)
	h.mux.HandleFunc("GET /api/docker/compose/job", h.composeJobStatus)
	h.mux.HandleFunc("POST /api/sys/du-settings", h.duSettings)
	h.mux.HandleFunc("GET /api/admin", h.adminStatus)
	h.mux.HandleFunc("POST /api/admin/unlock", h.adminUnlock)
	h.mux.HandleFunc("POST /api/admin/lock", h.adminLock)
	h.mux.HandleFunc("GET /api/term", h.term)
	h.mux.HandleFunc("GET /api/apps", h.appList)
	h.mux.HandleFunc("GET /api/apps/catalog", h.appCatalog)
	h.mux.HandleFunc("GET /api/apps/catalog/icon", h.appCatalogIcon)
	h.mux.HandleFunc("POST /api/apps/stage", h.appStage)
	h.mux.HandleFunc("GET /api/apps/stage-icon", h.appStageIcon)
	h.mux.HandleFunc("POST /api/apps/install", h.appInstall)
	h.mux.HandleFunc("DELETE /api/apps/{id}", h.appRemove)
	h.mux.HandleFunc("GET /api/apps/{id}/icon", h.appIcon)
	h.mux.HandleFunc("GET /api/apps/{id}/log", h.appLog)
	h.mux.HandleFunc("GET /api/apps/{id}/ui/{path...}", h.appUI)
	h.mux.HandleFunc("/api/apps/{id}/backend/{path...}", h.appBackendProxy)
	h.mux.HandleFunc("GET /api/code", h.codeStatus)
	h.mux.HandleFunc("POST /api/code/start", h.codeStart)
	h.mux.HandleFunc("POST /api/code/stop", h.codeStop)
	h.mux.HandleFunc("/code/", h.codeProxy)
	h.mux.HandleFunc("/code", h.codeProxy)
	return h
}

func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) { h.mux.ServeHTTP(w, r) }

func (h *handler) me(w http.ResponseWriter, r *http.Request) {
	host, _ := os.Hostname()
	writeJSON(w, http.StatusOK, map[string]any{
		"user":     h.env.User,
		"home":     h.env.Home,
		"shell":    h.env.Shell,
		"hostname": host,
		"uid":      os.Getuid(),
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

// writeErr sends the error in English, with a code the interface
// translates ("errors.<code>" in web/src/locales) when it has one.
// errCode is what the page needs to say err in its own words.
func errCode(err error) (status int, code string, args map[string]any) {
	status = http.StatusInternalServerError
	var he httpError
	switch {
	case errors.As(err, &he):
		status, code, args = he.status, he.code, he.args
	case errors.Is(err, fs.ErrNotExist):
		status, code = http.StatusNotFound, "not_found"
	case errors.Is(err, fs.ErrPermission):
		status, code = http.StatusForbidden, "permission_denied"
	case errors.Is(err, fs.ErrExist):
		status, code = http.StatusConflict, "exists"
	case errors.Is(err, syscall.ENOSPC):
		code = "no_space"
	case errors.Is(err, syscall.ENOTEMPTY):
		status, code = http.StatusConflict, "not_empty"
	}
	if code != "" && args == nil {
		if p := errPath(err); p != "" {
			args = map[string]any{"path": p}
		}
	}
	return status, code, args
}

func writeErr(w http.ResponseWriter, err error) {
	status, code, args := errCode(err)
	body := map[string]any{"error": cleanErr(err)}
	if code != "" {
		body["code"] = code
	}
	if args != nil {
		body["args"] = args
	}
	writeJSON(w, status, body)
}

func errPath(err error) string {
	var pe *fs.PathError
	if errors.As(err, &pe) {
		return pe.Path
	}
	var le *os.LinkError
	if errors.As(err, &le) {
		return le.New
	}
	return ""
}

type httpError struct {
	status int
	msg    string
	code   string
	args   map[string]any
}

// codedError: msg in English, code and args for the interface's translation.
func codedError(status int, code, msg string, args map[string]any) error {
	return httpError{status, msg, code, args}
}

func (e httpError) Error() string { return e.msg }

// Is matches errors by code (httpError holds a map, so == can't compare them).
func (e httpError) Is(target error) bool {
	t, ok := target.(httpError)
	return ok && t.code != "" && t.code == e.code
}

func badRequest(msg string) error { return httpError{status: http.StatusBadRequest, msg: msg} }

// badCode is a bad request the interface can translate: args are key/value pairs.
func badCode(code, msg string, args ...any) error {
	var a map[string]any
	if len(args) > 0 {
		a = map[string]any{}
		for i := 0; i+1 < len(args); i += 2 {
			a[fmt.Sprint(args[i])] = args[i+1]
		}
	}
	return httpError{status: http.StatusBadRequest, msg: msg, code: code, args: a}
}

// cleanErr turns *PathError & co into a short message.
func cleanErr(err error) string {
	var pe *fs.PathError
	if errors.As(err, &pe) {
		return pe.Op + " " + pe.Path + ": " + pe.Err.Error()
	}
	var le *os.LinkError
	if errors.As(err, &le) {
		return le.Op + " " + le.Old + " → " + le.New + ": " + le.Err.Error()
	}
	return err.Error()
}

func readJSON(r *http.Request, v any) error {
	dec := json.NewDecoder(http.MaxBytesReader(nil, r.Body, 1<<20))
	if err := dec.Decode(v); err != nil {
		return badRequest("invalid JSON body")
	}
	return nil
}
