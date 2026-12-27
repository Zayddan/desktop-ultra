package sysmgr

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"sync"
)

// UnitJob is a command run as a transient systemd unit (root): it keeps
// running when the page is closed or the session ends, and its output stays
// in the journal.
type UnitJob struct {
	Description string   `json:"description"`
	Running     bool     `json:"running"`
	Success     bool     `json:"success"`
	ExitCode    int      `json:"exitCode"`
	Started     int64    `json:"started"`
	Finished    int64    `json:"finished,omitempty"`
	Lines       []string `json:"lines"`
	Since       int      `json:"since"`
	Total       int      `json:"total"`
}

// starting: between "none is running" and the start, another start would stop
// the job that just began.
var starting sync.Mutex

// StartUnitJob runs argv as the transient unit (which must not be running).
func StartUnitJob(ctx context.Context, unit, description string, env []string, argv []string) error {
	if !systemdRunning() {
		return ErrNoSystemd
	}
	starting.Lock()
	defer starting.Unlock()
	if j, _ := UnitJobStatus(ctx, unit, -1); j != nil && j.Running {
		return errors.New("another job of this kind is still running: wait for it to finish")
	}
	// forget the previous run (kept until now to show how it ended)
	run(ctx, "systemctl", "stop", unit)
	run(ctx, "systemctl", "reset-failed", unit)
	args := []string{"--unit=" + unit, "--description=" + description, "--property=Type=exec", "--property=RemainAfterExit=yes"}
	for _, e := range env {
		args = append(args, "--setenv="+e)
	}
	args = append(args, "--")
	_, err := run(ctx, "systemd-run", append(args, argv...)...)
	return err
}

// UnitJobStatus reads the unit's last run; with since >= 0, its output lines
// from that index. nil when it never ran.
func UnitJobStatus(ctx context.Context, unit string, since int) (*UnitJob, error) {
	if !systemdRunning() {
		return nil, nil
	}
	out, err := run(ctx, "systemctl", "show", unit, "--property=LoadState,ActiveState,SubState,Result,ExecMainStatus,InvocationID,Description,ExecMainStartTimestamp,ExecMainExitTimestamp")
	if err != nil {
		return nil, err
	}
	p := map[string]string{}
	for _, line := range strings.Split(string(out), "\n") {
		if k, v, ok := strings.Cut(line, "="); ok {
			p[k] = v
		}
	}
	if p["LoadState"] == "not-found" || p["InvocationID"] == "" {
		return nil, nil
	}
	j := &UnitJob{Description: p["Description"], Lines: []string{}}
	j.Running = p["ActiveState"] == "activating" || p["ActiveState"] == "deactivating" || (p["ActiveState"] == "active" && p["SubState"] == "running")
	j.ExitCode, _ = strconv.Atoi(p["ExecMainStatus"])
	j.Success = !j.Running && p["Result"] == "success" && j.ExitCode == 0
	j.Started = parseSystemdTime(p["ExecMainStartTimestamp"])
	if !j.Running {
		j.Finished = parseSystemdTime(p["ExecMainExitTimestamp"])
	}
	jout, _ := command(ctx, "journalctl", "--no-pager", "-o", "cat", "_SYSTEMD_INVOCATION_ID="+p["InvocationID"]).Output()
	var lines []string
	for _, l := range strings.Split(strings.TrimRight(string(jout), "\n"), "\n") {
		if strings.TrimSpace(l) != "" {
			lines = append(lines, l)
		}
	}
	j.Total = len(lines)
	if since >= 0 {
		since = min(since, len(lines))
		j.Since = since
		j.Lines = append(j.Lines, lines[since:]...)
	}
	return j, nil
}
