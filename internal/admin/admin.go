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
	"desktop-ultra/internal/config"
	"desktop-ultra/internal/monitor"
	"desktop-ultra/internal/selfupdate"
	"desktop-ultra/internal/sysmgr"
)

type Request struct {
	ID   int64           `json:"id"`
	Op   string          `json:"op"`
	Args json.RawMessage `json:"args"`
}

type Response struct {
	ID    int64  `json:"id"`
	Data  any    `json:"data,omitempty"`
	Error string `json:"error,omitempty"`
}

// Ready is the first line the helper prints once it runs as root.
const Ready = `{"ready":true}`

// Main is the entry point of "desktop-ultra admin".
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
	mu.Lock()
	out.WriteString(Ready + "\n")
	out.Flush()
	mu.Unlock()

	sc := bufio.NewScanner(os.Stdin)
	sc.Buffer(make([]byte, 64*1024), 1<<20)
	var wg sync.WaitGroup
	for sc.Scan() {
		var req Request
		if err := json.Unmarshal(sc.Bytes(), &req); err != nil {
			continue
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			data, err := Dispatch(context.Background(), req.Op, req.Args)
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

// Dispatch runs one operation. It is also called in-process when the
// worker itself already runs as root (development mode).
func Dispatch(ctx context.Context, op string, args json.RawMessage) (any, error) {
	timeout := 2 * time.Minute
	if op == "docker-pull" {
		timeout = 30 * time.Minute // a big image on a slow link
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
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
		if req.Method != "GET" {
			log.Printf("docker: %s %s %s", req.Method, req.Path, req.Query.Encode())
		}
		return docker.Do(ctx, req)
	case "docker-run":
		var spec docker.RunSpec
		if err := json.Unmarshal(args, &spec); err != nil {
			return nil, errors.New("bad arguments")
		}
		log.Printf("docker: run %s", spec.Image)
		return docker.RunChecked(ctx, spec)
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
		log.Printf("compose: %s %s (%s)", a.Action, p.Name, p.File)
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
		log.Printf("systemctl %s %s", a.Action, a.Unit)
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
		log.Printf("kill -%s %d", a.Signal, a.PID)
		return nil, sysmgr.Signal(a.PID, a.Signal)
	case "accounts-shadow":
		return sysmgr.ShadowAll()
	case "user-create":
		var u sysmgr.UserSpec
		if err := json.Unmarshal(args, &u); err != nil {
			return nil, errors.New("bad arguments")
		}
		log.Printf("useradd %s (admin: %v)", u.Name, u.Admin)
		return nil, sysmgr.CreateUser(ctx, u)
	case "user-change":
		var c sysmgr.UserChange
		if err := json.Unmarshal(args, &c); err != nil {
			return nil, errors.New("bad arguments")
		}
		if err := protectSelf(c.Name, c.Disabled != nil && *c.Disabled, c.Groups); err != nil {
			return nil, err
		}
		log.Printf("usermod %s%s", c.Name, describeChange(c))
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
		log.Printf("userdel %s (remove home: %v)", a.Name, a.RemoveHome)
		return nil, sysmgr.DeleteUser(ctx, a.Name, a.RemoveHome)
	case "group-create", "group-delete":
		var a struct{ Name string }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		log.Printf("%s %s", op, a.Name)
		if op == "group-create" {
			return nil, sysmgr.CreateGroup(ctx, a.Name)
		}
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
		log.Printf("gpasswd -M %v %s", a.Members, a.Name)
		return nil, sysmgr.SetGroupMembers(ctx, a.Name, a.Members)
	case "hostname":
		var a struct{ Name string }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		log.Printf("hostname %s", a.Name)
		return nil, sysmgr.SetHostname(ctx, a.Name)
	case "timezone":
		var a struct{ Zone string }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		log.Printf("timezone %s", a.Zone)
		return nil, sysmgr.SetTimeZone(ctx, a.Zone)
	case "usage":
		var a struct{ Path string }
		if err := json.Unmarshal(args, &a); err != nil || !filepath.IsAbs(a.Path) {
			return nil, errors.New("bad arguments")
		}
		return sysmgr.DirUsage(ctx, a.Path)
	case "firewall":
		var a struct{ Keep []int }
		json.Unmarshal(args, &a)
		return sysmgr.FirewallStatus(ctx, a.Keep), nil
	case "firewall-add":
		var a struct {
			Rule sysmgr.FwChange
			Keep []int
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		log.Printf("firewall %s %s/%s from %q", a.Rule.Action, a.Rule.Port, a.Rule.Proto, a.Rule.From)
		return nil, sysmgr.AddFirewallRule(ctx, a.Rule, a.Keep)
	case "firewall-remove":
		var a struct {
			ID   string
			Keep []int
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		log.Printf("firewall delete %s", a.ID)
		return nil, sysmgr.RemoveFirewallRule(ctx, a.ID, a.Keep)
	case "firewall-enable":
		var a struct {
			On   bool
			Keep []int
		}
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		log.Printf("firewall enable %v", a.On)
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
		log.Printf("packages: %s %s", a.Kind, strings.Join(a.Packages, " "))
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
		log.Printf("update: Desktop Ultra %s", a.Version)
		return nil, sysmgr.StartUnitJob(ctx, selfupdate.Unit, "Desktop Ultra: update to "+a.Version, []string{"LC_ALL=C"}, []string{exe, "update", "-version", a.Version})
	case "du-update-status":
		var a struct{ Since int }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		return sysmgr.UnitJobStatus(ctx, selfupdate.Unit, a.Since)
	case "reboot":
		log.Print("reboot")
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
		log.Printf("installing app %s for everyone", a.ID)
		return nil, apps.Install(a.Src, apps.SystemDir, a.ID)
	case "app-remove":
		var a struct{ ID string }
		if err := json.Unmarshal(args, &a); err != nil {
			return nil, errors.New("bad arguments")
		}
		log.Printf("removing app %s (for everyone)", a.ID)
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
		return nil, saveWebhook(a.Path, a.Webhook, a.Clear)
	case "alerts-test":
		var a struct {
			Path    string
			Webhook monitor.Webhook
		}
		if err := json.Unmarshal(args, &a); err != nil || !filepath.IsAbs(a.Path) || filepath.Ext(a.Path) != ".json" {
			return nil, errors.New("bad arguments")
		}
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
		return nil, saveRules(a.Path, a.Rules)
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

func describeChange(c sysmgr.UserChange) string {
	var parts []string
	if c.FullName != nil {
		parts = append(parts, "full name")
	}
	if c.Shell != nil {
		parts = append(parts, "shell "+*c.Shell)
	}
	if c.Groups != nil {
		parts = append(parts, fmt.Sprintf("groups %v", *c.Groups))
	}
	if c.Password != nil {
		parts = append(parts, "password")
	}
	if c.Disabled != nil {
		parts = append(parts, fmt.Sprintf("disabled %v", *c.Disabled))
	}
	if len(parts) == 0 {
		return ""
	}
	return ": " + strings.Join(parts, ", ")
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
	log.Printf("settings changed (%s), restarting %s", path, unit)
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
		log.Printf("alerts webhook removed")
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
	log.Printf("alerts webhook set (%s, %s)", w.Host(), w.Format)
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
	log.Printf("alert rules changed")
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
	log.Printf("alerts webhook test (%s)", w.Host())
	return monitor.Send(ctx, w, monitor.TestMessage(host, settings.PublicURL))
}
