package monitor

import (
	"testing"

	"desktop-ultra/internal/sysmgr"
)

func TestTaskAlerts(t *testing.T) {
	got := serviceAlerts([]sysmgr.Service{
		{Name: "nginx.service", Active: "failed"},
		{Name: "ssh.service", Active: "active"},
		{Name: sysmgr.TaskPrefix + "backup.service", Description: "Backup", Active: "failed"},
	})
	if len(got) != 2 || got[0].ID != "service:nginx.service" || got[1].ID != "task:desktop-ultra-task-backup" {
		t.Fatalf("%+v", got)
	}
	if got[1].App != "tasks" || localized("fr", got[1]) != "La tâche « Backup » a échoué" {
		t.Errorf("%+v", got[1])
	}
	r := DefaultRules()
	r.Services.On = false
	if r.rule(got[0].ID).On || !r.rule(got[1].ID).On {
		t.Error("tasks follow the services' rule")
	}
}
