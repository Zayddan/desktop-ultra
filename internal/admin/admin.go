// Package admin is the privileged side of "administrative access".
//
// When a user unlocks administrative access, their worker runs
//
//	sudo -k -S -- /path/to/desktop-ultra admin
//
// and talks to the resulting root process over its stdin/stdout, one JSON
// object per line. This is the Cockpit model: it grants nothing the user
// could not already do with sudo, and sudo's policy, logging and lecture
// apply as usual. The helper only performs a fixed set of validated
// operations (no arbitrary commands) and exits when its stdin closes, i.e.
// when the session's worker goes away or the user locks access again.
package admin

import (
	"bufio"
	"cmp"
	"context"
	"desktop-ultra/internal/docker"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"desktop-ultra/internal/apps"
	"desktop-ultra/internal/audit"
	"desktop-ultra/internal/config"
	"desktop-ultra/internal/monitor"
	"desktop-ultra/internal/selfupdate"
	"desktop-ultra/internal/sysmgr"
)

type Request struct {
	ID   int64           `json:"id"`
	Op   string          `json:"op"`
	Args json.RawMessage `json:"args"`
	// Cancel stops the request with this ID, if it only reads
	Cancel int64 `json:"cancel,omitempty"`
}

// Cancellable ops only read: stopping one halfway changes nothing.
var Cancellable = map[string]bool{"usage": true}

type Response struct {
	ID    int64  `json:"id"`
	Data  any    `json:"data,omitempty"`
	Error string `json:"error,omitempty"`
}

// Ready is the first line the helper prints once it runs as root.
const Ready = `{"ready":true}`

// Main is the entry point of "desktop-ultra admin DATA-DIR".
func Main() {
	log.SetPrefix("[admin] ")
	log.SetFlags(0)
	if os.Geteuid() != 0 {
		fmt.Fprintln(os.Stderr, "desktop-ultra admin must run as root")
		os.Exit(1)
	}
	out := bufio.NewWriter(os.Stdout)
	var mu sync.Mutex
	send := func(v any) {
		b, _ := json.Marshal(v)
		mu.Lock()
		out.Write(b)
		out.WriteByte('\n')
		out.Flush()
		mu.Unlock()
	}
	dataDir := DefaultDataDir
	if len(os.Args) > 2 && filepath.IsAbs(os.Args[2]) {
		dataDir = filepath.Clean(os.Args[2])
	}
	user := os.Getenv("SUDO_USER")
	if user == "" {
		user = "root"
	}
	if err := audit.Record(dataDir, audit.Entry{Kind: audit.Unlock, User: user}); err != nil {
		log.Printf("audit: %v", err)
	}
	mu.Lock()
	out.WriteString(Ready + "\n")
	out.Flush()
	mu.Unlock()

	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 64*1024), 1<<20)
	var wg sync.WaitGroup
	var cmu sync.Mutex
	cancels := map[int64]context.CancelFunc{}
	for sc.Scan() {
		var req Request
		if err := json.Unmarshal(sc.Bytes(), &req); err != nil {
			continue
		}
		if req.Cancel != 0 {
			cmu.Lock()
			if c := cancels[req.Cancel]; c != nil {
				c()
			}
			cmu.Unlock()
			continue
		}
		ctx, cancel := context.WithCancel(context.Background())
		if Cancellable[req.Op] {
			cmu.Lock()
			cancels[req.ID] = cancel
			cmu.Unlock()
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() {
				cmu.Lock()
				delete(cancels, req.ID)
				cmu.Unlock()
				cancel()
			}()
			data, err := Run(ctx, dataDir, user, req.Op, req.Args)
			resp := Response{ID: req.ID, Data: data}
			if err != nil {
				resp.Error = err.Error()
			}
			send(resp)
		}()
	}
	if err := sc.Err(); err != nil && !errors.Is(err, io.EOF) {
		log.Print(err)
	}
	wg.Wait()
}

// DefaultDataDir is the daemon's -data-dir default.
const DefaultDataDir = "/var/lib/desktop-ultra"

type actionKey struct{}

type record struct {
	action, failure, code string
	args                  map[string]any
}

type A = map[string]any

// did names what an operation changes: it goes to the log and, once the
// operation returns, to the audit trail with its outcome.
func did(ctx context.Context, code string, args A, format string, a ...any) {
	msg := fmt.Sprintf(format, a...)
	log.Print(msg)
	if r, ok := ctx.Value(actionKey{}).(*record); ok {
		r.action, r.code, r.args = msg, code, args
	}
}

// failedWith marks the action as failed when the error is in an answer
// rather than returned (Docker's status codes).
func failedWith(ctx context.Context, msg string) {
	if r, ok := ctx.Value(actionKey{}).(*record); ok {
		r.failure = msg
	}
}

// Run is Dispatch plus the audit trail, for user (who unlocked access). It
// is also called in-process when the worker itself already runs as root
// (development mode).
func Run(ctx context.Context, dataDir, user, op string, args json.RawMessage) (any, error) {
	r := &record{}
	data, err := Dispatch(context.WithValue(ctx, actionKey{}, r), op, args)
	if r.action != "" {
		e := audit.Entry{Kind: audit.Action, User: user, Action: r.action, Code: r.code, Args: r.args, Error: r.failure}
		if err != nil {
			e.Error = err.Error()
		}
		if rerr := audit.Record(dataDir, e); rerr != nil {
			log.Printf("audit: %v", rerr)
		}
	}
	if op == "audit-log" {
		return audit.Read(dataDir, 2000)
	}
	return data, err
}

// Timeout is how long an operation may take.
func Timeout(op string) time.Duration {
	if op == "docker-pull" || op == "docker-update" {
		return 30 * time.Minute // a big image on a slow link
	}
	return 2 * time.Minute
}

// Dispatch runs one operation.
func Dispatch(ctx context.Context, op string, args json.RawMessage) (any, error) {
	ctx, cancel := context.WithTimeout(ctx, Timeout(op))
	defer cancel()
	switch op {
	case "docker", "docker-pull":
		var req docker.Request
		if err := json.Unmarshal(args, &req); err != nil {
			return nil, errors.New("bad arguments")
		}
		if err := docker.Allowed(req); err != nil {
			return nil, err
		}
		if (op == "docker-pull") != (req.Path == "/images/create") {
			return nil, errors.New("request not allowed")
		}
		if req.Method == "GET" {
			return docker.Do(ctx, req)
		}
		code, dargs, msg := dockerAction(ctx, req)
		did(ctx, code, dargs, "%s", msg)
		resp, err := docker.Do(ctx, req)
		if err == nil && resp.Status >= 400 {
			failedWith(ctx, dockerError(resp))
		}
		return resp, err
	case "docker-run":
		var spec docker.RunSpec
		if err := json.Unmarshal(args, &spec); err != nil {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "container_run", A{"image": spec.Image}, "Started a container from %s", spec.Image)
		return docker.RunChecked(ctx, spec)
	case "docker-network-create":
		var spec docker.NetworkSpec
		if err := json.Unmarshal(args, &spec); err != nil {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "network_created", A{"name": spec.Name}, "Created network %s", spec.Name)
		return nil, docker.CreateNetwork(ctx, spec)
	case "docker-network-link":
		var link docker.NetworkLink
		if err := json.Unmarshal(args, &link); err != nil || link.Check() != nil {
			return nil, errors.New("bad arguments")
		}
		name, network := containerName(ctx, link.Container), networkName(ctx, link.Network)
		if link.Connect {
			did(ctx, "network_connected", A{"name": name, "network": network}, "Connected container %s to network %s", name, network)
		} else {
			did(ctx, "network_disconnected", A{"name": name, "network": network}, "Disconnected container %s from network %s", name, network)
		}
		return nil, docker.LinkNetwork(ctx, link)
	case "docker-update":
		var a struct{ ID string }
		if err := json.Unmarshal(args, &a); err != nil || !docker.ValidContainerName(a.ID) {
			return nil, errors.New("bad arguments")
		}
		name := containerName(ctx, a.ID)
		did(ctx, "container_update", A{"name": name}, "Updated container %s", name)
		return docker.Update(ctx, a.ID)
	case "docker-rollback":
		var a struct{ ID string }
		if err := json.Unmarshal(args, &a); err != nil || !docker.ValidContainerName(a.ID) {
			return nil, errors.New("bad arguments")
		}
		name := containerName(ctx, a.ID)
		did(ctx, "container_rollback", A{"name": name}, "Put container %s back to its previous image", name)
		return docker.Rollback(ctx, a.ID)
	case "container-shell":
		var a struct{ ID, TTY string }
		if err := json.Unmarshal(args, &a); err != nil || !docker.ValidContainerName(a.ID) {
			return nil, errors.New("bad arguments")
		}
		owner, _ := strconv.ParseUint(os.Getenv("SUDO_UID"), 10, 32) // unset: already root
		name := containerName(ctx, a.ID)
		did(ctx, "container_shell", A{"name": name}, "Opened a shell in container %s", name)
		return nil, docker.StartShell(a.ID, a.TTY, uint32(owner))
	case "compose-job":
		var a struct {
			Project docker.ComposeProject
			Action  string
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		act, ok := docker.ComposeActions[a.Action]
		if !ok {
			return nil, errors.New("unknown action")
		}
		p := a.Project
		if err := p.Check(); err != nil {
			return nil, err
		}
		did(ctx, "compose_"+a.Action, A{"project": p.Name}, "Compose project %s: %s", p.Name, a.Action)
		if docker.ComposeChanges[a.Action] {
			docker.KeepProject(ctx, p.Name)
		}
		return nil, sysmgr.StartUnitJob(ctx, docker.ComposeUnit(p.Name), "Desktop Ultra: compose "+a.Action+" "+p.Name,
			[]string{"LC_ALL=C"}, docker.ComposeArgv(p, p.File, act...))
	case "compose-job-status":
		var a struct {
			Project string
			Since   int
		}
		if err := json.Unmarshal(args, &a); err != nil || !docker.ValidProjectName(a.Project) {
			return nil, errors.New("bad arguments")
		}
		return sysmgr.UnitJobStatus(ctx, docker.ComposeUnit(a.Project), a.Since)
	case "ping":
		return "pong", nil
	case "unit-action":
		var a struct{ Unit, Action string }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "unit_"+a.Action, A{"unit": a.Unit}, "%s %s", unitVerb(a.Action), a.Unit)
		return nil, sysmgr.UnitAction(ctx, a.Unit, a.Action)
	case "journal":
		var q sysmgr.JournalQuery
		if err := json.Unmarshal(args, &q); err != nil {
			return nil, errors.New("bad arguments")
		}
		return sysmgr.Journal(ctx, q)
	case "signal":
		var a struct {
			PID    int
			Signal string
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		name := procName(a.PID)
		shown := ""
		if name != "" {
			shown = " (" + name + ")"
		}
		did(ctx, "signal", A{"signal": a.Signal, "pid": a.PID, "name": name}, "Sent %s to process %d%s", a.Signal, a.PID, shown)
		return nil, sysmgr.Signal(a.PID, a.Signal)
	case "accounts-shadow":
		return sysmgr.ShadowAll()
	case "user-create":
		var u sysmgr.UserSpec
		if err := json.Unmarshal(args, &u); err != nil {
			return nil, errors.New("bad arguments")
		}
		did(ctx, map[bool]string{true: "admin_created", false: "user_created"}[u.Admin], A{"name": u.Name}, "Created user %s%s", u.Name, map[bool]string{true: ", an administrator"}[u.Admin])
		return nil, sysmgr.CreateUser(ctx, u)
	case "user-change":
		var c sysmgr.UserChange
		if err := json.Unmarshal(args, &c); err != nil {
			return nil, errors.New("bad arguments")
		}
		if err := protectSelf(c.Name, c.Disabled != nil && *c.Disabled, c.Groups); err != nil {
			return nil, err
		}
		changes, msg := describeChange(c)
		did(ctx, "user_changed", changes, "Changed user %s%s", c.Name, msg)
		return nil, sysmgr.ChangeUser(ctx, c)
	case "user-delete":
		var a struct {
			Name       string
			RemoveHome bool
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		if a.Name == os.Getenv("SUDO_USER") {
			return nil, errors.New("you can't delete your own account")
		}
		did(ctx, map[bool]string{true: "user_deleted_home", false: "user_deleted"}[a.RemoveHome], A{"name": a.Name}, "Deleted user %s%s", a.Name, map[bool]string{true: " and their home folder"}[a.RemoveHome])
		return nil, sysmgr.DeleteUser(ctx, a.Name, a.RemoveHome)
	case "group-create", "group-delete":
		var a struct{ Name string }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		if op == "group-create" {
			did(ctx, "group_created", A{"name": a.Name}, "Created group %s", a.Name)
			return nil, sysmgr.CreateGroup(ctx, a.Name)
		}
		did(ctx, "group_deleted", A{"name": a.Name}, "Deleted group %s", a.Name)
		return nil, sysmgr.DeleteGroup(ctx, a.Name)
	case "group-members":
		var a struct {
			Name    string
			Members []string
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		if me := os.Getenv("SUDO_USER"); me != "" && a.Name == sysmgr.AdminGroup() && !slices.Contains(a.Members, me) {
			return nil, errors.New("you can't remove yourself from the administrators here")
		}
		did(ctx, "group_members", A{"name": a.Name, "members": a.Members}, "Set the members of group %s: %s", a.Name, listOrNone(a.Members))
		return nil, sysmgr.SetGroupMembers(ctx, a.Name, a.Members)
	case "hostname":
		var a struct{ Name string }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "hostname", A{"name": a.Name}, "Renamed the server %s", a.Name)
		return nil, sysmgr.SetHostname(ctx, a.Name)
	case "timezone":
		var a struct{ Zone string }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "timezone", A{"zone": a.Zone}, "Set the time zone to %s", a.Zone)
		return nil, sysmgr.SetTimeZone(ctx, a.Zone)
	case "mount-drive":
		var m sysmgr.MountDrive
		if err := json.Unmarshal(args, &m); err != nil {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "drive_mounted", A{"device": m.Device, "mount": m.Mount}, "Mounted %s in %s", m.Device, m.Mount)
		return nil, sysmgr.Mount(ctx, m)
	case "mount-share":
		var s sysmgr.Share
		if err := json.Unmarshal(args, &s); err != nil {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "share_mounted", A{"share": s.Source(), "mount": s.Mount}, "Connected %s in %s", s.Source(), s.Mount)
		return nil, sysmgr.ConnectShare(ctx, s)
	case "mount-saved", "unmount", "mount-boot":
		var a struct {
			Mount    string
			Forget   bool
			Boot     bool
			UID, GID int
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		switch op {
		case "mount-saved":
			did(ctx, "mounted", A{"mount": a.Mount}, "Mounted %s", a.Mount)
			return nil, sysmgr.MountSaved(ctx, a.Mount)
		case "unmount":
			did(ctx, "unmounted", A{"mount": a.Mount}, "Unmounted %s", a.Mount)
			return nil, sysmgr.Unmount(ctx, a.Mount, a.Forget)
		}
		did(ctx, map[bool]string{true: "mount_boot_on", false: "mount_boot_off"}[a.Boot], A{"mount": a.Mount}, "%s %s at startup", map[bool]string{true: "Mount", false: "Don't mount"}[a.Boot], a.Mount)
		return nil, sysmgr.SetBoot(ctx, a.Mount, a.Boot, a.UID, a.GID)
	case "unit-save":
		var e sysmgr.UnitEdit
		if err := json.Unmarshal(args, &e); err != nil {
			return nil, errors.New("bad arguments")
		}
		found, err := sysmgr.SaveUnit(ctx, e)
		if len(found) > 0 {
			return found, nil // nothing was saved
		}
		if e.New {
			did(ctx, "unit_created", A{"unit": e.Name}, "Created %s", e.Name)
		} else {
			did(ctx, "unit_edited", A{"unit": e.Name}, "Edited %s", e.Name)
		}
		return nil, err
	case "unit-delete":
		var a struct{ Unit string }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "unit_deleted", A{"unit": a.Unit}, "Deleted %s", a.Unit)
		return nil, sysmgr.DeleteUnit(ctx, a.Unit)
	case "crontabs":
		return sysmgr.Crontabs(ctx), nil
	case "cron-change":
		var c sysmgr.CronChange
		if err := json.Unmarshal(args, &c); err != nil {
			return nil, errors.New("bad arguments")
		}
		if c.Delete {
			did(ctx, "cron_deleted", A{"user": c.Account}, "Deleted a job from the crontab of %s", c.Account)
		} else {
			did(ctx, "cron_changed", A{"user": c.Account, "command": c.Command}, "Changed a job in the crontab of %s: %s", c.Account, c.Command)
		}
		return nil, sysmgr.ChangeCron(ctx, c, false)
	case "task-save":
		var d sysmgr.TaskDef
		if err := json.Unmarshal(args, &d); err != nil {
			return nil, errors.New("bad arguments")
		}
		code, verb := "task_created", "Created"
		if d.ID != "" {
			code, verb = "task_changed", "Changed"
		}
		did(ctx, code, A{"name": d.Name, "user": d.User}, "%s the task %s, run as %s", verb, d.Name, d.User)
		return sysmgr.SaveTask(ctx, d)
	case "task-delete", "task-run", "task-stop", "task-on", "task-off":
		var a struct{ ID string }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		act := map[string]struct {
			code, verb string
			do         func(context.Context, string) error
		}{
			"task-delete": {"task_deleted", "Deleted", sysmgr.DeleteTask},
			"task-run":    {"task_run", "Ran", sysmgr.RunTimer},
			"task-stop":   {"task_stopped", "Stopped", sysmgr.StopTimer},
			"task-on":     {"task_on", "Turned on", func(ctx context.Context, id string) error { return sysmgr.ToggleTimer(ctx, id, true) }},
			"task-off":    {"task_off", "Turned off", func(ctx context.Context, id string) error { return sysmgr.ToggleTimer(ctx, id, false) }},
		}[op]
		name := sysmgr.TimerName(ctx, a.ID)
		did(ctx, act.code, A{"name": name}, "%s the task %s", act.verb, name)
		return nil, act.do(ctx, a.ID)
	case "trash-delete":
		var a struct {
			Dir   string
			Names []string
		}
		if err := json.Unmarshal(args, &a); err != nil || !filepath.IsAbs(a.Dir) || len(a.Names) == 0 {
			return nil, errors.New("bad arguments")
		}
		owner, _ := strconv.ParseUint(os.Getenv("SUDO_UID"), 10, 32) // unset: already root
		names := strings.Join(a.Names[:min(3, len(a.Names))], ", ")
		if len(a.Names) > 3 {
			names += "…"
		}
		did(ctx, "trash_delete", A{"names": names}, "Deleted from the Trash: %s", names)
		return nil, sysmgr.DeleteTrashed(a.Dir, uint32(owner), a.Names)
	case "usage":
		var a struct{ Path string }
		if err := json.Unmarshal(args, &a); err != nil || !filepath.IsAbs(a.Path) {
			return nil, errors.New("bad arguments")
		}
		return sysmgr.DirUsage(ctx, a.Path)
	case "firewall":
		var a struct{ Keep []sysmgr.KeepPort }
		json.Unmarshal(args, &a)
		return sysmgr.FirewallStatus(ctx, a.Keep), nil
	case "firewall-add":
		var a struct {
			Rule sysmgr.FwChange
			Keep []sysmgr.KeepPort
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "firewall_"+a.Rule.Action, A{"port": a.Rule.Port + prefixed("/", a.Rule.Proto), "from": a.Rule.From}, "Firewall: %s %s%s from %s", a.Rule.Action, a.Rule.Port, prefixed("/", a.Rule.Proto), cmp.Or(a.Rule.From, "anywhere"))
		return nil, sysmgr.AddFirewallRule(ctx, a.Rule, a.Keep)
	case "firewall-remove":
		var a struct {
			ID   string
			Keep []sysmgr.KeepPort
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "firewall_removed", A{"rule": a.ID}, "Firewall: removed rule %s", a.ID)
		return nil, sysmgr.RemoveFirewallRule(ctx, a.ID, a.Keep)
	case "firewall-enable":
		var a struct {
			On   bool
			Keep []sysmgr.KeepPort
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		onOff := map[bool]string{true: "on", false: "off"}[a.On]
		did(ctx, "firewall_"+onOff, nil, "Turned the firewall %s", onOff)
		return nil, sysmgr.SetUfw(ctx, a.On, a.Keep)
	case "ports":
		return sysmgr.ListeningPorts(), nil
	case "packages-job":
		var a struct {
			Kind     string
			Packages []string
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "packages_"+a.Kind, A{"packages": a.Packages}, "%s", packagesAction(a.Kind, a.Packages))
		return nil, sysmgr.StartPackageJob(ctx, a.Kind, a.Packages)
	case "packages-job-status":
		var a struct{ Since int }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		return sysmgr.PackageJobStatus(ctx, a.Since)
	case "packages-plan":
		var a struct {
			Action   string
			Packages []string
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		return sysmgr.PlanPackages(ctx, a.Action, a.Packages)
	case "du-update":
		var a struct{ Version string }
		if err := json.Unmarshal(args, &a); err != nil || !selfupdate.ValidVersion(a.Version) {
			return nil, errors.New("bad arguments")
		}
		exe, err := os.Executable()
		if err != nil {
			return nil, err
		}
		did(ctx, "du_updated", A{"version": a.Version}, "Updated Desktop Ultra to %s", a.Version)
		return nil, sysmgr.StartUnitJob(ctx, selfupdate.Unit, "Desktop Ultra: update to "+a.Version, []string{"LC_ALL=C"}, []string{exe, "update", "-version", a.Version})
	case "du-update-status":
		var a struct{ Since int }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		return sysmgr.UnitJobStatus(ctx, selfupdate.Unit, a.Since)
	case "reboot":
		did(ctx, "server_restarted", nil, "Restarted the server")
		return nil, sysmgr.Reboot(ctx)
	case "app-install":
		var a struct{ Src, ID string }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		// an app the worker downloaded and the user reviewed
		if !filepath.IsAbs(a.Src) || !strings.HasPrefix(filepath.Clean(a.Src), filepath.Clean(os.TempDir())+"/") {
			return nil, errors.New("unexpected app location")
		}
		did(ctx, "app_installed", A{"id": a.ID}, "Installed app %s for everyone", a.ID)
		return nil, apps.Install(a.Src, apps.SystemDir, a.ID)
	case "app-remove":
		var a struct{ ID string }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "app_removed", A{"id": a.ID}, "Removed app %s for everyone", a.ID)
		return nil, apps.Remove(apps.SystemDir, a.ID)
	case "du-settings":
		var a struct {
			Path     string
			Unit     string
			Settings config.Settings
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "settings_changed", nil, "Changed Desktop Ultra's settings")
		return applySettings(a.Path, a.Unit, a.Settings)
	case "alerts-webhook":
		var a struct {
			Path    string
			Webhook monitor.Webhook
			Clear   bool
		}
		if err := json.Unmarshal(args, &a); err != nil || !filepath.IsAbs(a.Path) || filepath.Ext(a.Path) != ".json" {
			return nil, errors.New("bad arguments")
		}
		if a.Clear {
			did(ctx, "webhook_removed", nil, "Removed the alerts webhook")
		} else {
			did(ctx, "webhook_set", A{"host": a.Webhook.Host()}, "Set the alerts webhook%s", prefixed(" to ", a.Webhook.Host()))
		}
		return nil, saveWebhook(a.Path, a.Webhook, a.Clear)
	case "alerts-test":
		var a struct {
			Path    string
			Webhook monitor.Webhook
		}
		if err := json.Unmarshal(args, &a); err != nil || !filepath.IsAbs(a.Path) || filepath.Ext(a.Path) != ".json" {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "webhook_test", A{"host": a.Webhook.Host()}, "Sent a test alert%s", prefixed(" to ", a.Webhook.Host()))
		return nil, testWebhook(ctx, a.Path, a.Webhook)
	case "alerts-webhook-get":
		var a struct{ Path string }
		if err := json.Unmarshal(args, &a); err != nil || !filepath.IsAbs(a.Path) || filepath.Ext(a.Path) != ".json" {
			return nil, errors.New("bad arguments")
		}
		f, err := monitor.LoadFile(monitor.FilePath(a.Path))
		if err != nil {
			return nil, err
		}
		return map[string]string{"template": f.Webhook.Template, "headers": f.Webhook.Headers}, nil
	case "alerts-rules":
		var a struct {
			Path  string
			Rules monitor.Rules
		}
		if err := json.Unmarshal(args, &a); err != nil || !filepath.IsAbs(a.Path) || filepath.Ext(a.Path) != ".json" {
			return nil, errors.New("bad arguments")
		}
		did(ctx, "alert_rules_changed", nil, "Changed the alert rules")
		return nil, saveRules(a.Path, a.Rules)
	case "audit-log":
		return nil, nil // read by Run, which knows the data directory
	case "ssh-logins":
		return sysmgr.SSHLogins(ctx)
	}
	return nil, fmt.Errorf("unknown operation %q", op)
}

// protectSelf refuses changes that would lock the administrator out.
func protectSelf(name string, disabling bool, groups *[]string) error {
	me := os.Getenv("SUDO_USER")
	if me == "" || name != me {
		return nil
	}
	if disabling {
		return errors.New("you can't disable your own account")
	}
	if groups != nil {
		if g := sysmgr.AdminGroup(); g != "" && !slices.Contains(*groups, g) {
			users, _, err := sysmgr.Accounts()
			if err == nil {
				for _, u := range users {
					if u.Name == me && slices.Contains(u.Groups, g) {
						return errors.New("you can't remove your own administrator rights here")
					}
				}
			}
		}
	}
	return nil
}

func describeChange(c sysmgr.UserChange) (A, string) {
	args := A{"name": c.Name}
	var parts, changed []string
	if c.FullName != nil {
		parts, changed = append(parts, "full name"), append(changed, "fullName")
	}
	if c.Shell != nil {
		parts, changed = append(parts, "shell "+*c.Shell), append(changed, "shell")
		args["shell"] = *c.Shell
	}
	if c.Groups != nil {
		parts, changed = append(parts, "groups "+listOrNone(*c.Groups)), append(changed, "groups")
		args["groups"] = *c.Groups
	}
	if c.Password != nil {
		parts, changed = append(parts, "password"), append(changed, "password")
	}
	if c.Disabled != nil {
		d := map[bool]string{true: "disabled", false: "enabled"}[*c.Disabled]
		parts, changed = append(parts, d), append(changed, d)
	}
	args["changed"] = changed
	if len(parts) == 0 {
		return args, ""
	}
	return args, ": " + strings.Join(parts, ", ")
}

var unitRE = regexp.MustCompile(`^desktop-ultra[A-Za-z0-9@._-]*\.service$`)

// applySettings writes Desktop Ultra's settings and restarts the daemon a
// moment later (from a transient timer: the restart ends this process).
func applySettings(path, unit string, s config.Settings) (any, error) {
	if !filepath.IsAbs(path) || filepath.Ext(path) != ".json" {
		return nil, errors.New("unexpected settings file path")
	}
	if !unitRE.MatchString(unit) {
		return nil, errors.New("Desktop Ultra is not running as a systemd service here: change its settings in " + path + " and restart it")
	}
	if err := config.Apply(path, s, os.Getenv("SUDO_USER")); err != nil {
		return nil, err
	}
	cmd := exec.Command("systemd-run", "--quiet", "--on-active=2", "--timer-property=AccuracySec=100ms",
		"--unit=desktop-ultra-apply-"+strconv.FormatInt(time.Now().Unix(), 10), "systemctl", "restart", unit)
	if out, err := cmd.CombinedOutput(); err != nil {
		config.Revert(path)
		return nil, fmt.Errorf("could not schedule the restart: %s", strings.TrimSpace(string(out)))
	}
	return map[string]any{"restartIn": 2, "confirmWithin": int(config.ConfirmWindow.Seconds())}, nil
}

// saveWebhook keeps the saved address when none is given: the app never
// sees it again once saved.
func saveWebhook(configPath string, w monitor.Webhook, clear bool) error {
	path := monitor.FilePath(configPath)
	f, err := monitor.LoadFile(path)
	if err != nil {
		return err
	}
	if clear {
		f.Webhook = monitor.Webhook{}
		return monitor.SaveFile(path, f)
	}
	if w.URL == "" {
		if f.Webhook.URL == "" {
			return errors.New("webhook: an http:// or https:// address")
		}
		w.URL = f.Webhook.URL
	}
	f.Webhook = w
	if err := monitor.SaveFile(path, f); err != nil {
		return err
	}
	return nil
}

func saveRules(configPath string, r monitor.Rules) error {
	path := monitor.FilePath(configPath)
	f, err := monitor.LoadFile(path)
	if err != nil {
		return err
	}
	f.Rules = r
	if err := monitor.SaveFile(path, f); err != nil {
		return err
	}
	return nil
}

func testWebhook(ctx context.Context, configPath string, w monitor.Webhook) error {
	if w.URL == "" {
		f, err := monitor.LoadFile(monitor.FilePath(configPath))
		if err != nil {
			return err
		}
		w.URL = f.Webhook.URL
	}
	if err := w.Validate(); err != nil {
		return err
	}
	host, _ := os.Hostname()
	settings, _ := config.Load(configPath)
	return monitor.Send(ctx, w, monitor.TestMessage(host, settings.PublicURL, w.Lang))
}

func prefixed(prefix, s string) string {
	if s == "" {
		return ""
	}
	return prefix + s
}

func listOrNone(l []string) string {
	if len(l) == 0 {
		return "none"
	}
	return strings.Join(l, ", ")
}

func unitVerb(action string) string {
	switch action {
	case "stop":
		return "Stopped"
	}
	return strings.ToUpper(action[:1]) + action[1:] + map[bool]string{true: "d", false: "ed"}[strings.HasSuffix(action, "e")]
}

func procName(pid int) string {
	b, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/comm")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

func packagesAction(kind string, pkgs []string) string {
	switch kind {
	case "refresh":
		return "Checked for software updates"
	case "upgrade":
		return "Installed all software updates"
	case "update":
		return "Installed updates: " + listOrNone(pkgs)
	case "install":
		return "Installed packages: " + listOrNone(pkgs)
	case "remove":
		return "Removed packages: " + listOrNone(pkgs)
	}
	return "Packages: " + kind
}

var dockerPathRE = regexp.MustCompile(`^/(containers|images|volumes|networks)/(.+?)(?:/(\w+))?$`)

// dockerAction names a Docker request, with the container's name rather
// than its ID.
func dockerAction(ctx context.Context, req docker.Request) (string, A, string) {
	if req.Path == "/images/create" {
		ref := req.Query.Get("fromImage") + prefixed(":", req.Query.Get("tag"))
		return "image_pulled", A{"ref": ref}, "Pulled image " + ref
	}
	m := dockerPathRE.FindStringSubmatch(req.Path)
	if m == nil {
		return "docker_request", A{"request": req.Method + " " + req.Path}, "Docker: " + req.Method + " " + req.Path
	}
	kind, name, verb := strings.TrimSuffix(m[1], "s"), m[2], m[3]
	if name == "prune" {
		return m[1] + "_pruned", nil, "Removed unused " + m[1]
	}
	switch kind {
	case "container":
		name = containerName(ctx, name)
	case "network":
		name = networkName(ctx, name)
	}
	if req.Method == "DELETE" {
		return kind + "_removed", A{"name": name}, "Removed " + kind + " " + name
	}
	return kind + "_" + verb, A{"name": name}, unitVerb(verb) + " " + kind + " " + name
}

func networkName(ctx context.Context, id string) string {
	var list []struct {
		ID   string `json:"Id"`
		Name string
	}
	if resp, err := docker.Do(ctx, docker.Request{Method: "GET", Path: "/networks"}); err == nil && json.Unmarshal(resp.Body, &list) == nil {
		for _, n := range list {
			if n.ID == id {
				return n.Name
			}
		}
	}
	return id[:min(12, len(id))]
}

func containerName(ctx context.Context, id string) string {
	resp, err := docker.Do(ctx, docker.Request{Method: "GET", Path: "/containers/" + id + "/json"})
	if err == nil && resp.Status == 200 {
		var c struct{ Name string }
		if json.Unmarshal(resp.Body, &c) == nil && c.Name != "" {
			return strings.TrimPrefix(c.Name, "/")
		}
	}
	if len(id) > 12 {
		return id[:12]
	}
	return id
}

func dockerError(resp *docker.Response) string {
	var e struct{ Message string }
	if json.Unmarshal(resp.Body, &e) == nil && e.Message != "" {
		return e.Message
	}
	return "Docker answered " + strconv.Itoa(resp.Status)
}
