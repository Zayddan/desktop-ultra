package monitor

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"desktop-ultra/internal/sysmgr"
)

// How often drives are asked for their health: they change slowly, and
// asking too often keeps some of them from going to sleep.
const (
	drivesEvery = time.Hour
	// ... and at most, while Disks is open
	drivesFresh = 10 * time.Minute
)

// DriveWatcher keeps the last health each drive gave. It is saved: a drive
// asleep since a restart keeps its alert.
type DriveWatcher struct {
	path string
	kick chan struct{}

	mu        sync.Mutex
	drives    []sysmgr.Drive
	installed bool
	at        time.Time
}

func NewDriveWatcher(dataDir string) *DriveWatcher {
	d := &DriveWatcher{path: filepath.Join(dataDir, "drives.json"), kick: make(chan struct{}, 1), installed: sysmgr.SmartInstalled()}
	if b, err := os.ReadFile(d.path); err == nil {
		json.Unmarshal(b, &d.drives)
	}
	return d
}

// Current is the physical drives, and whether smartctl is there to read them.
func (d *DriveWatcher) Current() ([]sysmgr.Drive, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.drives, d.installed
}

// Refresh reads the drives again soon, when the last time is old or smartctl
// was just installed.
func (d *DriveWatcher) Refresh() {
	d.mu.Lock()
	stale := time.Since(d.at) > drivesFresh || d.installed != sysmgr.SmartInstalled()
	d.mu.Unlock()
	if stale {
		select {
		case d.kick <- struct{}{}:
		default:
		}
	}
}

func (d *DriveWatcher) Run(ctx context.Context) {
	tick := time.NewTicker(drivesEvery)
	defer tick.Stop()
	for {
		d.check(ctx)
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-d.kick:
		}
	}
}

func (d *DriveWatcher) check(ctx context.Context) {
	list := sysmgr.Drives(ctx)
	installed := sysmgr.SmartInstalled()
	d.mu.Lock()
	before := d.drives
	d.mu.Unlock()
	read := sysmgr.ReadSmart
	if !installed {
		read = nil
	}
	list = updateDrives(ctx, list, before, read)
	d.mu.Lock()
	d.drives, d.installed, d.at = list, installed, time.Now()
	d.mu.Unlock()
	if b, err := json.Marshal(list); err == nil {
		if err := os.WriteFile(d.path, b, 0o600); err != nil {
			log.Printf("drives: %v", err)
		}
	}
}

// updateDrives reads each drive. One that doesn't answer (asleep, busy) keeps
// what it last said.
func updateDrives(ctx context.Context, list, before []sysmgr.Drive, read func(context.Context, sysmgr.Drive) (*sysmgr.DriveHealth, error)) []sysmgr.Drive {
	last := map[string]*sysmgr.DriveHealth{}
	for _, b := range before {
		last[driveKey(b)] = b.Health
	}
	for i := range list {
		list[i].Health = last[driveKey(list[i])]
		if read == nil {
			continue
		}
		h, err := read(ctx, list[i])
		switch {
		case err == nil:
			list[i].Health = h
		case errors.Is(err, sysmgr.ErrDriveAsleep):
			list[i].Asleep = true
		case errors.Is(err, sysmgr.ErrNoSmart):
			list[i].Health = nil
		}
	}
	return list
}

// driveKey stays the same when sda becomes sdb.
func driveKey(d sysmgr.Drive) string {
	if d.Serial != "" {
		return d.Serial
	}
	return d.Name
}

func driveAlerts(list []sysmgr.Drive) []Alert {
	var out []Alert
	for _, d := range list {
		if d.Health == nil {
			continue
		}
		name := strings.TrimSpace(d.Model)
		if name == "" {
			name = d.Name
		} else {
			name += " (" + d.Name + ")"
		}
		a := Alert{App: "disks", Args: map[string]any{"name": name}}
		switch d.Health.State {
		case sysmgr.DriveFailing:
			a.Text, a.Code, a.Critical = "Drive “"+name+"” is failing: back up its data now", "drive_failing", true
		case sysmgr.DriveErrors:
			a.Text, a.Code = "Drive “"+name+"” has errors", "drive_errors"
		case sysmgr.DriveWorn:
			a.Text, a.Code = "Drive “"+name+"” is worn out", "drive_worn"
		default:
			continue
		}
		// the state is in the ID: getting worse is a new alert
		a.ID = "drive:" + d.Health.State + ":" + driveKey(d)
		out = append(out, a)
	}
	return out
}
