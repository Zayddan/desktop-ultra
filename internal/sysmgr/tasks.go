package sysmgr

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// Task is something the server runs on a schedule: a task made here (a
// systemd timer and its service), another timer, or a cron job.
type Task struct {
	ID        string `json:"id"`   // the timer's unit name, or cron:…
	Kind      string `json:"kind"` // task, timer, cron
	Name      string `json:"name"`
	Command   string `json:"command"`
	User      string `json:"user"`
	Schedule  string `json:"schedule,omitempty"` // as cron writes it
	Timers    string `json:"timers,omitempty"`   // as systemd writes it
	Enabled   bool   `json:"enabled"`
	CanToggle bool   `json:"canToggle"`
	Next      int64  `json:"next,omitempty"`
	Last      int64  `json:"last,omitempty"`
	Finished  int64  `json:"finished,omitempty"`
	Running   bool   `json:"running,omitempty"`
	// Result is success, stopped, or systemd's word for what went wrong;
	// empty when it isn't known (cron doesn't say)
	Result   string `json:"result,omitempty"`
	ExitCode int    `json:"exitCode,omitempty"`
	Unit     string `json:"unit,omitempty"` // the service it runs

	Crontab string `json:"crontab,omitempty"` // the account whose crontab it is in
	File    string `json:"file,omitempty"`
	Line    int    `json:"line,omitempty"`
	Version string `json:"version,omitempty"`
	Script  string `json:"script,omitempty"` // Command, to run it outside cron
}

const (
	// TaskPrefix starts the unit names of the tasks made here.
	TaskPrefix = "desktop-ultra-task-"
	unitDir    = "/etc/systemd/system"
	stampDir   = "/var/lib/systemd/timers"
)

// ListTimers reads every timer, with how its service last went.
func ListTimers(ctx context.Context) ([]Task, error) {
	if !systemdRunning() {
		return nil, ErrNoSystemd
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	var names []string
	for _, args := range [][]string{
		{"list-unit-files", "--type=timer", "--no-legend", "--no-pager"},
		{"list-units", "--type=timer", "--all", "--no-legend", "--plain", "--no-pager"},
	} {
		out, err := run(ctx, "systemctl", args...)
		if err != nil {
			return nil, err
		}
		for line := range strings.Lines(string(out)) {
			for _, f := range strings.Fields(line) {
				if strings.HasSuffix(f, ".timer") {
					if ValidUnit(f) && !strings.Contains(f, "@.") && !slices.Contains(names, f) {
						names = append(names, f)
					}
					break
				}
			}
		}
	}
	timers, err := showUnits(ctx, names, "Id,Description,LoadState,ActiveState,UnitFileState,Unit,FragmentPath,NextElapseUSecRealtime,NextElapseUSecMonotonic,LastTriggerUSec,TimersCalendar,TimersMonotonic")
	if err != nil {
		return nil, err
	}
	timers = slices.DeleteFunc(timers, func(t unitProps) bool { return t.get("LoadState") != "loaded" || !ValidUnit(t.get("Unit")) })
	units := make([]string, len(timers))
	for i, t := range timers {
		units[i] = t.get("Unit")
	}
	services, err := showUnits(ctx, units, "Id,Description,ActiveState,SubState,Result,ExecMainCode,ExecMainStatus,ExecMainStartTimestamp,ExecMainExitTimestamp,User,FragmentPath")
	if err != nil {
		return nil, err
	}
	if len(services) != len(timers) {
		return nil, errors.New("unexpected answer from systemctl")
	}
	boot := time.Unix(bootTime(), 0)
	list := []Task{}
	seen := map[string]bool{}
	for i, t := range timers {
		if id := t.get("Id"); !seen[id] {
			seen[id] = true
			list = append(list, timerTask(t, services[i], boot))
		}
	}
	return list, nil
}

type unitProps map[string][]string

func (p unitProps) get(k string) string {
	if v := p[k]; len(v) > 0 {
		return v[0]
	}
	return ""
}

// showUnits asks for properties whose values hold on one line.
func showUnits(ctx context.Context, names []string, props string) ([]unitProps, error) {
	if len(names) == 0 {
		return nil, nil
	}
	out, err := run(ctx, "systemctl", append([]string{"show", "--no-pager", "-p", props, "--"}, names...)...)
	if err != nil {
		return nil, err
	}
	return parseUnits(string(out)), nil
}

func parseUnits(out string) []unitProps {
	var list []unitProps
	for block := range strings.SplitSeq(strings.TrimSpace(out), "\n\n") {
		p := unitProps{}
		for line := range strings.SplitSeq(block, "\n") {
			if k, v, ok := strings.Cut(line, "="); ok {
				p[k] = append(p[k], v)
			}
		}
		list = append(list, p)
	}
	return list
}

var timerSpec = regexp.MustCompile(`^\{ (\S+?)=(.*?) ; next_elapse=`)

func timerTask(t, s unitProps, boot time.Time) Task {
	id := t.get("Id")
	state := t.get("UnitFileState")
	task := Task{
		ID: id, Kind: "timer", Name: t.get("Description"), User: s.get("User"), Unit: t.get("Unit"),
		// a static timer is started by another unit, and has no switch
		Enabled:   state == "enabled" || state != "disabled" && t.get("ActiveState") == "active",
		CanToggle: state == "enabled" || state == "disabled",
		Last:      parseSystemdTime(t.get("LastTriggerUSec")),
	}
	if task.User == "" {
		task.User = "root"
	}
	if task.Name == "" || task.Name == id {
		task.Name = s.get("Description")
	}
	if t.get("ActiveState") == "active" {
		task.Next = parseSystemdTime(t.get("NextElapseUSecRealtime"))
		if span := parseSpan(t.get("NextElapseUSecMonotonic")); span > 0 && boot.Unix() > 0 {
			if at := boot.Add(span).UnixMilli(); task.Next == 0 || at < task.Next {
				task.Next = at
			}
		}
	}
	var specs []string
	for _, v := range append(slices.Clone(t["TimersCalendar"]), t["TimersMonotonic"]...) {
		if m := timerSpec.FindStringSubmatch(v); m != nil {
			specs = append(specs, strings.TrimSuffix(strings.Replace(m[1], "USec", "Sec", 1), "=")+"="+m[2])
		}
	}
	task.Timers = strings.Join(specs, "\n")

	task.Running = slices.Contains([]string{"activating", "deactivating", "reloading"}, s.get("ActiveState")) || s.get("SubState") == "running"
	task.ExitCode, _ = strconv.Atoi(s.get("ExecMainStatus"))
	if start := parseSystemdTime(s.get("ExecMainStartTimestamp")); start > 0 {
		task.Last, task.Finished = start, parseSystemdTime(s.get("ExecMainExitTimestamp"))
		task.Result = s.get("Result")
		if task.Result == "success" && task.ExitCode != 0 && s.get("ExecMainCode") == "2" {
			task.Result = "stopped"
		}
	} else if s.get("ActiveState") == "failed" {
		task.Result = s.get("Result")
	}
	if task.Running {
		task.Finished, task.Result, task.ExitCode = 0, "", 0
	}

	service, _ := readCapped(s.get("FragmentPath"), 256<<10)
	task.Command = unitValue(string(service), "ExecStart")
	if strings.HasPrefix(id, TaskPrefix) {
		timer, _ := readCapped(t.get("FragmentPath"), 256<<10)
		if d, ok := parseTaskUnits(string(timer), string(service)); ok {
			task.Kind, task.Command, task.Schedule = "task", d.Command, d.Schedule
		}
	}
	return task
}

// unitValue is a setting's first value in a unit file, continued lines joined.
func unitValue(file, key string) string {
	file = strings.ReplaceAll(file, "\\\n", " ")
	for line := range strings.SplitSeq(file, "\n") {
		if k, v, ok := strings.Cut(line, "="); ok && strings.TrimSpace(k) == key {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

var spanUnits = map[string]float64{
	"us": 1e-6, "ms": 1e-3, "s": 1, "min": 60, "h": 3600, "d": 86400, "w": 7 * 86400, "month": 2629800, "y": 31557600,
}

var spanRe = regexp.MustCompile(`^([\d.]+)([a-z]+)$`)

// parseSpan reads systemd's "2d 3h 15min 1.5s"; 0 when there is none.
func parseSpan(s string) time.Duration {
	total := 0.0
	for _, f := range strings.Fields(s) {
		m := spanRe.FindStringSubmatch(f)
		if m == nil {
			return 0
		}
		n, err := strconv.ParseFloat(m[1], 64)
		unit, ok := spanUnits[m[2]]
		if err != nil || !ok {
			return 0
		}
		total += n * unit
	}
	return time.Duration(total * float64(time.Second))
}

// TaskDef is a task made here, as its sheet fills it.
type TaskDef struct {
	ID       string `json:"id"` // empty for a new one
	Name     string `json:"name"`
	User     string `json:"user"`
	Schedule string `json:"schedule"`
	Command  string `json:"command"`
	// the cron job it takes the place of
	Replaces *CronChange `json:"replaces,omitempty"`
}

func (d TaskDef) Validate() error {
	if d.ID != "" && !ValidTask(d.ID) {
		return errors.New("invalid task")
	}
	if strings.TrimSpace(d.Name) == "" {
		return coded("task_name", "a task needs a name")
	}
	if len(d.Name) > 200 || strings.ContainsFunc(d.Name, unicode.IsControl) || strings.Contains(d.Name, `\`) {
		return coded("task_bad_name", "this name can't be used")
	}
	if strings.TrimSpace(d.Command) == "" {
		return coded("task_command", "a task needs a command")
	}
	if len(d.Command) > 32<<10 || strings.Contains(d.Command, "\x00") {
		return coded("task_long", "this command is too long: put it in a script")
	}
	if !accountRe.MatchString(d.User) {
		return errors.New("invalid account")
	}
	if d.Replaces != nil && !d.Replaces.Delete {
		return errors.New("invalid task")
	}
	_, err := SchedulePreview(d.Schedule, 1)
	return err
}

// ValidTask reports whether id is the timer of a task made here.
func ValidTask(id string) bool {
	return ValidUnit(id) && strings.HasPrefix(id, TaskPrefix) && strings.HasSuffix(id, ".timer")
}

var execEscape = strings.NewReplacer(`\`, `\\`, `"`, `\"`, `%`, `%%`, `$`, `$$`, "\n", `\n`, "\t", `\t`)
var execUnescape = strings.NewReplacer(`\\`, `\`, `\"`, `"`, `%%`, `%`, `$$`, `$`, `\n`, "\n", `\t`, "\t")

const (
	taskShell   = `/bin/sh -c "`
	taskComment = "# Made by Desktop Ultra, in Scheduled Tasks.\n"
)

func (d TaskDef) units() (timer, service string, err error) {
	spec, err := parseCron(d.Schedule)
	if err != nil {
		return "", "", err
	}
	name := strings.ReplaceAll(strings.TrimSpace(d.Name), "%", "%%")
	when, deps := "OnBootSec=30s\n", "Wants=network-online.target\nAfter=network-online.target\n"
	if !spec.reboot {
		when, deps = "", ""
		for _, c := range spec.calendars() {
			when += "OnCalendar=" + c + "\n"
		}
		when += "Persistent=true\n"
	}
	timer = taskComment + "[Unit]\nDescription=" + name + "\n\n[Timer]\n" + when + "AccuracySec=1s\n" +
		"\n[Install]\nWantedBy=timers.target\n\n[X-Desktop-Ultra]\nSchedule=" + strings.Join(strings.Fields(d.Schedule), " ") + "\n"
	service = taskComment + "[Unit]\nDescription=" + name + "\n" + deps + "\n[Service]\nType=oneshot\nUser=" + d.User +
		"\nWorkingDirectory=-~\nExecStart=" + taskShell + execEscape.Replace(cleanScript(d.Command)) + "\"\n"
	return timer, service, nil
}

func cleanScript(s string) string {
	return strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n"))
}

// parseTaskUnits reads back what units wrote. A file edited by hand since
// isn't one the sheet can show: false.
func parseTaskUnits(timer, service string) (TaskDef, bool) {
	exec := unitValue(service, "ExecStart")
	cmd, ok := strings.CutPrefix(exec, taskShell)
	if !ok || !strings.HasSuffix(cmd, `"`) {
		return TaskDef{}, false
	}
	d := TaskDef{
		Name:     strings.ReplaceAll(unitValue(timer, "Description"), "%%", "%"),
		User:     unitValue(service, "User"),
		Schedule: unitValue(timer, "Schedule"),
		Command:  execUnescape.Replace(strings.TrimSuffix(cmd, `"`)),
	}
	t, s, err := d.units()
	return d, err == nil && t == timer && s == service
}

var unaccent = strings.NewReplacer(
	"à", "a", "â", "a", "ä", "a", "á", "a", "ã", "a", "å", "a", "ç", "c", "é", "e", "è", "e", "ê", "e", "ë", "e",
	"í", "i", "ì", "i", "î", "i", "ï", "i", "ñ", "n", "ó", "o", "ò", "o", "ô", "o", "ö", "o", "õ", "o", "ø", "o",
	"ú", "u", "ù", "u", "û", "u", "ü", "u", "ÿ", "y", "œ", "oe", "æ", "ae", "ß", "ss",
)

func taskSlug(name string) string {
	var b strings.Builder
	for _, r := range unaccent.Replace(strings.ToLower(name)) {
		switch {
		case r >= 'a' && r <= 'z' || r >= '0' && r <= '9':
			b.WriteRune(r)
		case b.Len() > 0 && !strings.HasSuffix(b.String(), "-"):
			b.WriteByte('-')
		}
		if b.Len() >= 40 {
			break
		}
	}
	if s := strings.Trim(b.String(), "-"); s != "" {
		return s
	}
	return "task"
}

func taskFiles(id string) (timer, service string) {
	timer = filepath.Join(unitDir, id)
	return timer, strings.TrimSuffix(timer, ".timer") + ".service"
}

func writeUnit(path, text string) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, []byte(text), 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// SaveTask creates or changes a task, and returns its ID. Needs root.
func SaveTask(ctx context.Context, d TaskDef) (string, error) {
	if err := d.Validate(); err != nil {
		return "", err
	}
	if !systemdRunning() {
		return "", ErrNoSystemd
	}
	if _, err := user.Lookup(d.User); err != nil {
		return "", errors.New("this account doesn't exist")
	}
	timer, service, err := d.units()
	if err != nil {
		return "", err
	}
	id, on := d.ID, true
	if id == "" {
		slug := taskSlug(d.Name)
		for n := 1; ; n++ {
			id = TaskPrefix + slug + ".timer"
			if n > 1 {
				id = fmt.Sprintf("%s%s-%d.timer", TaskPrefix, slug, n)
			}
			if t, _ := taskFiles(id); !exists(t) {
				break
			}
		}
	} else {
		if t, _ := taskFiles(id); !exists(t) {
			return "", errors.New("this task no longer exists")
		}
		on = timerEnabled(ctx, id)
		if _, err := run(ctx, "systemctl", "stop", "--", id); err != nil {
			return "", err
		}
	}
	timerPath, servicePath := taskFiles(id)
	oldTimer, _ := os.ReadFile(timerPath)
	oldService, _ := os.ReadFile(servicePath)
	err = func() error {
		if err := writeUnit(servicePath, service); err != nil {
			return err
		}
		if err := writeUnit(timerPath, timer); err != nil {
			return err
		}
		if _, err := run(ctx, "systemctl", "daemon-reload"); err != nil {
			return err
		}
		if on {
			if err := switchTask(ctx, id, true); err != nil {
				return err
			}
		}
		if d.Replaces != nil {
			return ChangeCron(ctx, *d.Replaces, false)
		}
		return nil
	}()
	if err == nil {
		return id, nil
	}
	if d.ID == "" {
		DeleteTask(ctx, id)
		return "", err
	}
	writeUnit(timerPath, string(oldTimer))
	writeUnit(servicePath, string(oldService))
	run(ctx, "systemctl", "daemon-reload")
	if on {
		switchTask(ctx, id, true)
	}
	return "", err
}

func timerEnabled(ctx context.Context, id string) bool {
	u, err := showUnits(ctx, []string{id}, "UnitFileState")
	return err == nil && len(u) == 1 && u[0].get("UnitFileState") == "enabled"
}

func switchTask(ctx context.Context, id string, on bool) error {
	if !on {
		_, err := run(ctx, "systemctl", "disable", "--now", "--", id)
		return err
	}
	timer, _ := taskFiles(id)
	b, err := os.ReadFile(timer)
	if err != nil {
		return err
	}
	// systemd catches up on the runs missed since the stamp: those of the
	// time it was off, or of its former schedule, aren't missed ones
	os.Remove(filepath.Join(stampDir, "stamp-"+id))
	args := []string{"enable", "--now", "--", id}
	if unitValue(string(b), "OnBootSec") != "" {
		// started now, it would run at once: the boot is already past
		args = []string{"enable", "--", id}
	}
	_, err = run(ctx, "systemctl", args...)
	return err
}

// ToggleTimer turns any timer on or off. Needs root.
func ToggleTimer(ctx context.Context, id string, on bool) error {
	if !ValidUnit(id) || !strings.HasSuffix(id, ".timer") {
		return errors.New("invalid timer")
	}
	if ValidTask(id) {
		return switchTask(ctx, id, on)
	}
	action := map[bool]string{true: "enable", false: "disable"}[on]
	_, err := run(ctx, "systemctl", action, "--now", "--", id)
	return err
}

func timerService(ctx context.Context, id string) (string, error) {
	if !ValidUnit(id) || !strings.HasSuffix(id, ".timer") {
		return "", errors.New("invalid timer")
	}
	u, err := showUnits(ctx, []string{id}, "LoadState,Unit")
	if err != nil {
		return "", err
	}
	if len(u) != 1 || u[0].get("LoadState") != "loaded" || !ValidUnit(u[0].get("Unit")) {
		return "", errors.New("this task no longer exists")
	}
	return u[0].get("Unit"), nil
}

// RunTimer starts what a timer runs, without waiting for its end. Needs root.
func RunTimer(ctx context.Context, id string) error {
	unit, err := timerService(ctx, id)
	if err != nil {
		return err
	}
	_, err = run(ctx, "systemctl", "start", "--no-block", "--", unit)
	return err
}

// StopTimer stops what a timer is running. Needs root.
func StopTimer(ctx context.Context, id string) error {
	unit, err := timerService(ctx, id)
	if err != nil {
		return err
	}
	if _, err := run(ctx, "systemctl", "stop", "--", unit); err != nil {
		return err
	}
	// stopped on purpose isn't a failure
	run(ctx, "systemctl", "reset-failed", "--", unit)
	return nil
}

// DeleteTask removes a task made here. Needs root.
func DeleteTask(ctx context.Context, id string) error {
	if !ValidTask(id) {
		return errors.New("invalid task")
	}
	timer, service := taskFiles(id)
	unit := filepath.Base(service)
	run(ctx, "systemctl", "disable", "--now", "--", id)
	run(ctx, "systemctl", "stop", "--", unit)
	for _, p := range []string{timer, service, filepath.Join(stampDir, "stamp-"+id)} {
		if err := os.Remove(p); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	_, err := run(ctx, "systemctl", "daemon-reload")
	run(ctx, "systemctl", "reset-failed", "--", id, unit)
	return err
}

// TimerName is what a timer is called, for the audit trail.
func TimerName(ctx context.Context, id string) string {
	if ValidUnit(id) {
		if u, err := showUnits(ctx, []string{id}, "Description"); err == nil && len(u) == 1 && u[0].get("Description") != "" {
			return u[0].get("Description")
		}
	}
	return id
}
