package sysmgr

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestCronNext(t *testing.T) {
	from := time.Date(2026, 12, 25, 12, 30, 20, 0, time.UTC) // a Friday
	for _, c := range []struct{ schedule, want string }{
		{"* * * * *", "2026-12-25 12:31"},
		{"30 12 * * *", "2026-12-26 12:30"},
		{"*/15 * * * *", "2026-12-25 12:45"},
		{"5/20 * * * *", "2026-12-25 12:45"},
		{"0 3 * * 7", "2026-12-27 03:00"},
		{"0 3 * * sun", "2026-12-27 03:00"},
		{"0 3 * * mon-fri", "2026-12-28 03:00"},
		{"0 0 31 * *", "2026-12-31 00:00"},
		{"0 0 29 2 *", "2028-02-29 00:00"},
		{"@monthly", "2027-01-01 00:00"},
		{"0 0 1 * mon", "2026-12-28 00:00"},
		{"0 0 */31 * mon", "2027-02-01 00:00"},
	} {
		spec, err := parseCron(c.schedule)
		if err != nil {
			t.Errorf("%s: %v", c.schedule, err)
			continue
		}
		if got := spec.next(from, 1); len(got) != 1 || got[0].Format("2006-01-02 15:04") != c.want {
			t.Errorf("%s: %v, want %s", c.schedule, got, c.want)
		}
	}
	for _, bad := range []string{"", "* * * *", "60 * * * *", "* 24 * * *", "* * 0 * *", "*/0 * * * *", "5-1 * * * *", "a * * * *", "+5 * * * *", "* * * * 8", "@never", "1,,2 * * * *"} {
		if _, err := parseCron(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	if _, err := SchedulePreview("0 0 30 2 *", 1); err == nil {
		t.Error("30 February accepted")
	}
}

func TestCronCalendars(t *testing.T) {
	for _, c := range []struct{ schedule, want string }{
		{"* * * * *", "*-*-* *:*:00"},
		{"30 3 * * *", "*-*-* 03:30:00"},
		{"0,30 * * * 1-5", "Mon,Tue,Wed,Thu,Fri *-*-* *:00,30:00"},
		{"0 0 1 1 *", "*-01-01 00:00:00"},
		{"0 4 1 * 0", "*-*-01 04:00:00|Sun *-*-* 04:00:00"},
	} {
		spec, _ := parseCron(c.schedule)
		if got := strings.Join(spec.calendars(), "|"); got != c.want {
			t.Errorf("%s: %s, want %s", c.schedule, got, c.want)
		}
	}
}

func TestTaskUnits(t *testing.T) {
	for _, command := range []string{
		`/usr/local/bin/backup --all`,
		"set -e\ncd /srv && echo \"$HOME\" > a.txt\nprintf '%s\\n' \"50%\"\t# tab",
		`echo \\n "\$PATH" $$ %h ; echo 'x'`,
		`grep "a\"b" x\`,
	} {
		for _, schedule := range []string{"30 3 * * *", "@reboot", "0 0 1 * 1"} {
			d := TaskDef{Name: "Sauvegarde 100% à midi", User: "root", Schedule: schedule, Command: command}
			if err := d.Validate(); err != nil {
				t.Fatal(err)
			}
			timer, service, err := d.units()
			if err != nil {
				t.Fatal(err)
			}
			if strings.Count(service, "\n") != strings.Count(strings.ReplaceAll(service, "\r", "\n"), "\n") || strings.Count(service, "ExecStart=") != 1 {
				t.Errorf("the command leaks out of its line:\n%s", service)
			}
			got, ok := parseTaskUnits(timer, service)
			if !ok || got != d {
				t.Errorf("read back %+v, want %+v", got, d)
			}
			if _, ok := parseTaskUnits(timer, service+"Nice=5\n"); ok {
				t.Error("a service edited by hand still taken for the sheet's")
			}
		}
	}
	good := TaskDef{Name: "a", User: "root", Schedule: "@daily", Command: "true"}
	for name, change := range map[string]func(*TaskDef){
		"no name":    func(d *TaskDef) { d.Name = " " },
		"two lines":  func(d *TaskDef) { d.Name = "a\n[Service]" },
		"account":    func(d *TaskDef) { d.User = "root\nGroup=x" },
		"no command": func(d *TaskDef) { d.Command = "\n" },
		"schedule":   func(d *TaskDef) { d.Schedule = "0 3 * *" },
		"other unit": func(d *TaskDef) { d.ID = "apt-daily.timer" },
		"path":       func(d *TaskDef) { d.ID = "desktop-ultra-task-/../../x.timer" },
	} {
		d := good
		change(&d)
		if d.Validate() == nil {
			t.Errorf("%s accepted", name)
		}
	}
}

const crontab = `SHELL=/bin/bash
MAILTO=""

# Photos
0 3 * * * rsync -a ~/photos /mnt
# a block
# of comments
*/5 * * * * date +\%F >> log
# (disabled) @daily echo hi
# 0 4 * * * old
PATH=/opt/bin:/usr/bin
@reboot mail me%hello
`

func TestCrontab(t *testing.T) {
	jobs := parseCrontab(crontab, false)
	var got []string
	for _, j := range jobs {
		got = append(got, j.name+"|"+j.schedule+"|"+j.command+"|"+map[bool]string{true: "on", false: "off"}[j.enabled])
	}
	want := []string{
		"Photos|0 3 * * *|rsync -a ~/photos /mnt|on",
		`|*/5 * * * *|date +\%F >> log|on`,
		"|@daily|echo hi|off",
		"|@reboot|mail me%hello|on",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("got %q", got)
	}
	if s := jobs[1].asScript(); s != `/bin/bash -c 'date +%F >> log'` {
		t.Errorf("script %q", s)
	}
	if s := jobs[3].asScript(); s != "" {
		t.Errorf("a command with an input: %q", s)
	}

	c := CronChange{Account: "demo", Version: cronVersion(crontab), Line: jobs[0].line, Schedule: "0 5 * * *", Command: "x", Enabled: false}
	out, err := c.apply(crontab)
	if err != nil || out != strings.Replace(crontab, "# Photos\n0 3 * * * rsync -a ~/photos /mnt", "# (disabled) 0 5 * * * x", 1) {
		t.Errorf("change: %v\n%s", err, out)
	}
	c.Delete, c.Line = true, jobs[1].line
	if out, err = c.apply(crontab); err != nil || out != strings.Replace(crontab, "*/5 * * * * date +\\%F >> log\n", "", 1) {
		t.Errorf("delete: %v\n%s", err, out)
	}
	if _, err = c.apply(crontab + "\n"); !errors.Is(err, ErrCronChanged) {
		t.Errorf("a crontab that changed: %v", err)
	}

	sys := parseCrontab("17 * * * * root cd / && run-parts /etc/cron.hourly\n", true)
	if len(sys) != 1 || sys[0].user != "root" || sys[0].command != "cd / && run-parts /etc/cron.hourly" {
		t.Errorf("system crontab: %+v", sys)
	}
}

func TestTaskSlug(t *testing.T) {
	for name, want := range map[string]string{"Vérif des œufs !": "verif-des-oeufs", "  -- ": "task", "備份": "task", "A/../b": "a-b"} {
		if got := taskSlug(name); got != want {
			t.Errorf("%q: %q, want %q", name, got, want)
		}
	}
}

func TestTimerTask(t *testing.T) {
	units := parseUnits(`Unit=clean.service
TimersMonotonic={ OnUnitActiveUSec=1d ; next_elapse=0 }
TimersMonotonic={ OnBootUSec=15min ; next_elapse=15min 13.520434s }
NextElapseUSecRealtime=
NextElapseUSecMonotonic=15min 13.5s
LastTriggerUSec=
Id=clean.timer
Description=Clean
ActiveState=active
UnitFileState=static

Id=clean.service
ActiveState=failed
SubState=failed
Result=exit-code
ExecMainCode=1
ExecMainStatus=3
ExecMainStartTimestamp=Fri 2026-12-25 12:00:00 UTC
ExecMainExitTimestamp=Fri 2026-12-25 12:00:05 UTC
`)
	boot := time.UnixMilli(1_700_000_000_000)
	got := timerTask(units[0], units[1], boot)
	if got.Next != boot.UnixMilli()+913_500 || !got.Enabled || got.CanToggle || got.User != "root" {
		t.Errorf("%+v", got)
	}
	if got.Timers != "OnUnitActiveSec=1d\nOnBootSec=15min" {
		t.Errorf("timers %q", got.Timers)
	}
	if got.Result != "exit-code" || got.ExitCode != 3 || got.Finished-got.Last != 5000 {
		t.Errorf("result %+v", got)
	}
	units[1]["Result"], units[1]["ExecMainCode"], units[1]["ExecMainStatus"] = []string{"success"}, []string{"2"}, []string{"15"}
	if got = timerTask(units[0], units[1], boot); got.Result != "stopped" {
		t.Errorf("stopped on purpose: %+v", got)
	}
}
