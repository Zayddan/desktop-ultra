package sysmgr

import "testing"

// Written by 0.8.0. A task whose files aren't word for word what units()
// writes counts as edited by hand, and can't be changed in its sheet any
// more: when units() changes, parseTaskUnits has to know this form too.
func TestOldTask(t *testing.T) {
	const timer = `# Made by Desktop Ultra, in Scheduled Tasks.
[Unit]
Description=Nightly copy 100%%

[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true
AccuracySec=1s

[Install]
WantedBy=timers.target

[X-Desktop-Ultra]
Schedule=30 3 * * *
`
	const service = `# Made by Desktop Ultra, in Scheduled Tasks.
[Unit]
Description=Nightly copy 100%%

[Service]
Type=oneshot
User=ada
WorkingDirectory=-~
ExecStart=/bin/sh -c "cd /srv\nrsync -a \"$$HOME/photos\" /mnt/photos"
`
	want := TaskDef{Name: "Nightly copy 100%", User: "ada", Schedule: "30 3 * * *", Command: "cd /srv\nrsync -a \"$HOME/photos\" /mnt/photos"}
	if got, ok := parseTaskUnits(timer, service); !ok || got != want {
		t.Errorf("%v %+v, want %+v", ok, got, want)
	}
}
