package sysmgr

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

// CodedError is an error the interface can say in its own language.
type CodedError struct {
	Code string
	Msg  string
	Args map[string]any
}

func (e *CodedError) Error() string { return e.Msg }

func coded(code, msg string) error { return &CodedError{Code: code, Msg: msg} }

var cronMacros = map[string]string{
	"@yearly": "0 0 1 1 *", "@annually": "0 0 1 1 *", "@monthly": "0 0 1 * *",
	"@weekly": "0 0 * * 0", "@daily": "0 0 * * *", "@midnight": "0 0 * * *", "@hourly": "0 * * * *",
}

const atReboot = "@reboot"

var cronFields = [5]struct {
	lo, hi int
	names  []string
}{
	{0, 59, nil},
	{0, 23, nil},
	{1, 31, nil},
	{1, 12, []string{"jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"}},
	{0, 7, []string{"sun", "mon", "tue", "wed", "thu", "fri", "sat"}},
}

// cronSpec is a parsed cron schedule: a set of values for each field.
type cronSpec struct {
	reboot bool
	sets   [5]uint64
	// cron runs on either the day of the month or the day of the week when
	// both are restricted, on both otherwise
	either bool
}

func (c *cronSpec) has(field, v int) bool { return c.sets[field]&(1<<v) != 0 }

func parseCron(text string) (*cronSpec, error) {
	text = strings.ToLower(strings.TrimSpace(text))
	if text == atReboot {
		return &cronSpec{reboot: true}, nil
	}
	if m, ok := cronMacros[text]; ok {
		text = m
	}
	parts := strings.Fields(text)
	if len(parts) != 5 {
		return nil, coded("schedule_fields", "a schedule has 5 fields: minute, hour, day, month, weekday")
	}
	c := &cronSpec{}
	for i, p := range parts {
		set, ok := parseCronField(p, cronFields[i].lo, cronFields[i].hi, cronFields[i].names)
		if !ok {
			return nil, &CodedError{Code: "schedule_value", Msg: fmt.Sprintf("“%s” isn't valid in a schedule", p), Args: map[string]any{"value": p}}
		}
		c.sets[i] = set
	}
	if c.has(4, 7) {
		c.sets[4] = c.sets[4]&^(1<<7) | 1
	}
	c.either = !strings.HasPrefix(parts[2], "*") && !strings.HasPrefix(parts[4], "*")
	return c, nil
}

func parseCronField(text string, lo, hi int, names []string) (uint64, bool) {
	num := func(s string) (int, bool) {
		if i := slices.Index(names, s); i >= 0 {
			return i + lo, true
		}
		n, err := strconv.Atoi(s)
		return n, err == nil && s[0] != '+' && n >= lo && n <= hi
	}
	var set uint64
	for part := range strings.SplitSeq(text, ",") {
		step := 1
		part, s, stepped := strings.Cut(part, "/")
		if stepped {
			n, err := strconv.Atoi(s)
			if err != nil || n < 1 {
				return 0, false
			}
			step = n
		}
		a, b := lo, hi
		if part != "*" {
			from, to, isRange := strings.Cut(part, "-")
			var ok bool
			if a, ok = num(from); !ok {
				return 0, false
			}
			switch {
			case isRange:
				if b, ok = num(to); !ok || b < a {
					return 0, false
				}
			case !stepped:
				b = a
			}
		}
		for v := a; v <= b; v += step {
			set |= 1 << v
		}
	}
	return set, true
}

// next lists the next n runs after a moment, in its time zone.
func (c *cronSpec) next(after time.Time, n int) []time.Time {
	runs := []time.Time{}
	if c.reboot {
		return runs
	}
	y, m, d := after.Date()
	// 29 February comes back after 8 years at most
	for i := range 366*8 + 1 {
		day := time.Date(y, m, d+i, 12, 0, 0, 0, after.Location())
		if !c.has(3, int(day.Month())) {
			continue
		}
		inMonth, inWeek := c.has(2, day.Day()), c.has(4, int(day.Weekday()))
		if c.either && !inMonth && !inWeek || !c.either && (!inMonth || !inWeek) {
			continue
		}
		for h := range 24 {
			if !c.has(1, h) {
				continue
			}
			for mi := range 60 {
				if !c.has(0, mi) {
					continue
				}
				t := time.Date(day.Year(), day.Month(), day.Day(), h, mi, 0, 0, after.Location())
				if t.After(after) && t.Hour() == h {
					if runs = append(runs, t); len(runs) == n {
						return runs
					}
				}
			}
		}
	}
	return runs
}

// calendars is the schedule as systemd's OnCalendar= lines.
func (c *cronSpec) calendars() []string {
	field := func(i int) string {
		lo, hi := cronFields[i].lo, cronFields[i].hi
		var vals []string
		for v := lo; v <= hi; v++ {
			if c.has(i, v) {
				vals = append(vals, fmt.Sprintf("%02d", v))
			}
		}
		if len(vals) == hi-lo+1 {
			return "*"
		}
		return strings.Join(vals, ",")
	}
	var days []string
	for v := range 7 {
		if c.has(4, v) {
			days = append(days, time.Weekday(v).String()[:3])
		}
	}
	week := strings.Join(days, ",") + " "
	if len(days) == 7 {
		week = ""
	}
	at := field(1) + ":" + field(0) + ":00"
	if c.either {
		return []string{"*-" + field(3) + "-" + field(2) + " " + at, week + "*-" + field(3) + "-* " + at}
	}
	return []string{week + "*-" + field(3) + "-" + field(2) + " " + at}
}

// SchedulePreview is the next runs of a cron schedule (ms), none for @reboot.
func SchedulePreview(schedule string, n int) ([]int64, error) {
	c, err := parseCron(schedule)
	if err != nil {
		return nil, err
	}
	out := []int64{}
	for _, t := range c.next(time.Now(), n) {
		out = append(out, t.UnixMilli())
	}
	if len(out) == 0 && !c.reboot {
		return nil, coded("schedule_never", "this schedule never comes")
	}
	return out, nil
}

// A job turned off stays in the crontab behind this prefix (the Cron Jobs
// app wrote the same one).
const cronOff = "# (disabled) "

var (
	cronJobRe  = regexp.MustCompile(`^\s*(@[A-Za-z]+|\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+(\S.*)$`)
	cronEnvRe  = regexp.MustCompile(`^\s*["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*=\s*(.*?)\s*$`)
	cronNameRe = regexp.MustCompile(`^#\s*(\S.*)$`)
	accountRe  = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}\$?$`)
)

// ErrCronChanged: someone else wrote the crontab since it was read.
var ErrCronChanged = coded("cron_changed", "this crontab changed in the meantime: try again")

type cronLine struct {
	line     int
	named    bool // the comment just above is its name
	name     string
	schedule string
	user     string
	command  string
	enabled  bool
	env      [][2]string // the variables set above it
}

func cronJobOf(line string) (schedule, command string, ok bool) {
	if cronEnvRe.MatchString(line) {
		return "", "", false
	}
	m := cronJobRe.FindStringSubmatch(line)
	if m == nil {
		return "", "", false
	}
	if _, err := parseCron(m[1]); err != nil {
		return "", "", false
	}
	return m[1], strings.TrimSpace(m[2]), true
}

// parseCrontab finds the jobs of a crontab; those of /etc have the account
// to run as before the command.
func parseCrontab(text string, system bool) []cronLine {
	var jobs []cronLine
	var env [][2]string
	lines := strings.Split(text, "\n")
	comment := func(i int) bool { return i >= 0 && strings.HasPrefix(lines[i], "#") }
	for i, line := range lines {
		body, off := strings.CutPrefix(line, cronOff)
		schedule, command, ok := cronJobOf(body)
		if !ok {
			if m := cronEnvRe.FindStringSubmatch(line); m != nil {
				env = append(slices.Clip(env), [2]string{m[1], unquoteCron(m[2])})
			}
			continue
		}
		j := cronLine{line: i, schedule: schedule, command: command, enabled: !off, env: env}
		if system {
			f := strings.Fields(command)
			if len(f) < 2 || !accountRe.MatchString(f[0]) {
				continue
			}
			j.user = f[0]
			j.command = strings.TrimSpace(strings.TrimPrefix(command, f[0]))
		}
		// a comment on its own just above is the job's name; a block of them,
		// or a job someone commented out, isn't
		if comment(i-1) && !comment(i-2) {
			m := cronNameRe.FindStringSubmatch(strings.TrimRight(lines[i-1], " \t\r"))
			if m != nil {
				if _, _, commented := cronJobOf(m[1]); !commented {
					j.name, j.named = m[1], true
				}
			}
		}
		jobs = append(jobs, j)
	}
	return jobs
}

func unquoteCron(s string) string {
	if len(s) >= 2 && (s[0] == '"' || s[0] == '\'') && s[len(s)-1] == s[0] {
		return s[1 : len(s)-1]
	}
	return s
}

func shellQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// asScript is the job's command as a script that does the same outside cron,
// "" when it can't be said that way.
func (j cronLine) asScript() string {
	var cmd strings.Builder
	for i := 0; i < len(j.command); i++ {
		c := j.command[i]
		if c == '\\' && i+1 < len(j.command) && j.command[i+1] == '%' {
			continue
		}
		if c == '%' && (i == 0 || j.command[i-1] != '\\') {
			return "" // what follows is the command's input
		}
		cmd.WriteByte(c)
	}
	script, exports := cmd.String(), ""
	for _, e := range j.env {
		switch e[0] {
		case "MAILTO", "MAILFROM", "LOGNAME", "USER":
		case "CRON_TZ", "TZ":
			return ""
		case "SHELL":
			if e[1] != "/bin/sh" {
				script = e[1] + " -c " + shellQuote(cmd.String())
			}
		default:
			exports += "export " + e[0] + "=" + shellQuote(e[1]) + "\n"
		}
	}
	return exports + script
}

func cronVersion(text string) string {
	h := sha256.Sum256([]byte(text))
	return hex.EncodeToString(h[:8])
}

// readCrontab reads an account's crontab; "" is the one running this.
func readCrontab(ctx context.Context, account string) (string, error) {
	args := []string{"-l"}
	if account != "" {
		args = []string{"-u", account, "-l"}
	}
	var stderr bytes.Buffer
	cmd := command(ctx, "crontab", args...)
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if errors.Is(err, exec.ErrNotFound) {
		return "", coded("no_crontab", "crontab isn't installed on this server")
	}
	if err != nil {
		if strings.Contains(strings.ToLower(stderr.String()), "no crontab") {
			return "", nil
		}
		return "", errors.New(firstLine(strings.TrimSpace(stderr.String() + " ")))
	}
	return string(out), nil
}

func cronTasks(text, account, file string) []Task {
	list := []Task{}
	now := time.Now()
	for _, j := range parseCrontab(text, account == "") {
		t := Task{
			Kind: "cron", Name: j.name, Command: j.command, User: j.user, Schedule: j.schedule, Enabled: j.enabled,
			CanToggle: account != "", Crontab: account, File: file, Line: j.line,
		}
		if account != "" {
			t.ID = fmt.Sprintf("cron:%s:%d", account, j.line)
			t.User, t.Version, t.Script = account, cronVersion(text), j.asScript()
		} else {
			t.ID = fmt.Sprintf("cron:%s:%d", file, j.line)
		}
		if spec, err := parseCron(j.schedule); err == nil && j.enabled {
			if runs := spec.next(now, 1); len(runs) > 0 {
				t.Next = runs[0].UnixMilli()
			}
		}
		list = append(list, t)
	}
	return list
}

// OwnCrontab is the jobs of the account running this.
func OwnCrontab(ctx context.Context, account string) []Task {
	text, err := readCrontab(ctx, "")
	if err != nil {
		return nil
	}
	return cronTasks(text, account, "")
}

// Crontabs is the jobs in every account's crontab. Needs root.
func Crontabs(ctx context.Context) []Task {
	list := []Task{}
	for _, dir := range []string{"/var/spool/cron/crontabs", "/var/spool/cron/tabs", "/var/spool/cron"} {
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if !e.Type().IsRegular() || !accountRe.MatchString(e.Name()) {
				continue
			}
			if text, err := readCrontab(ctx, e.Name()); err == nil {
				list = append(list, cronTasks(text, e.Name(), "")...)
			}
		}
		break
	}
	return list
}

// SystemCron is the jobs of /etc/crontab and /etc/cron.d.
func SystemCron() []Task {
	list := []Task{}
	files := []string{"/etc/crontab"}
	entries, _ := os.ReadDir("/etc/cron.d")
	for _, e := range entries {
		if !strings.ContainsAny(e.Name(), ".~") {
			files = append(files, filepath.Join("/etc/cron.d", e.Name()))
		}
	}
	for _, f := range files {
		if b, err := readCapped(f, 256<<10); err == nil {
			list = append(list, cronTasks(string(b), "", f)...)
		}
	}
	return list
}

// CronChange replaces or deletes one job of an account's crontab, leaving
// every other line as it is.
type CronChange struct {
	Account  string `json:"account"`
	Version  string `json:"version"`
	Line     int    `json:"line"`
	Delete   bool   `json:"delete"`
	Name     string `json:"name"`
	Schedule string `json:"schedule"`
	Command  string `json:"command"`
	Enabled  bool   `json:"enabled"`
}

func (c CronChange) Validate() error {
	if !accountRe.MatchString(c.Account) {
		return errors.New("invalid account")
	}
	if c.Delete {
		return nil
	}
	if _, err := SchedulePreview(c.Schedule, 1); err != nil {
		return err
	}
	if strings.TrimSpace(c.Command) == "" {
		return coded("task_command", "a task needs a command")
	}
	if strings.ContainsAny(c.Command+c.Name+c.Schedule, "\n\r\x00") {
		return coded("cron_one_line", "a cron job is one line of text")
	}
	return nil
}

func (c CronChange) apply(text string) (string, error) {
	if cronVersion(text) != c.Version {
		return "", ErrCronChanged
	}
	jobs := parseCrontab(text, false)
	i := slices.IndexFunc(jobs, func(j cronLine) bool { return j.line == c.Line })
	if i < 0 {
		return "", ErrCronChanged
	}
	first := c.Line
	if jobs[i].named {
		first--
	}
	var with []string
	if !c.Delete {
		if name := strings.TrimSpace(c.Name); name != "" {
			with = append(with, "# "+name)
		}
		line := strings.TrimSpace(c.Schedule) + " " + strings.TrimSpace(c.Command)
		if !c.Enabled {
			line = cronOff + line
		}
		with = append(with, line)
	}
	return strings.Join(slices.Replace(strings.Split(text, "\n"), first, c.Line+1, with...), "\n"), nil
}

// ChangeCron applies c; own: to the crontab of the account running this.
func ChangeCron(ctx context.Context, c CronChange, own bool) error {
	if err := c.Validate(); err != nil {
		return err
	}
	account, args := "", []string{"-"}
	if !own {
		account, args = c.Account, []string{"-u", c.Account, "-"}
	}
	text, err := readCrontab(ctx, account)
	if err != nil {
		return err
	}
	if text, err = c.apply(text); err != nil {
		return err
	}
	cmd := command(ctx, "crontab", args...)
	cmd.Stdin = strings.NewReader(text)
	if out, err := cmd.CombinedOutput(); err != nil {
		if msg := strings.TrimSpace(string(out)); msg != "" {
			return errors.New(firstLine(msg))
		}
		return err
	}
	return nil
}
