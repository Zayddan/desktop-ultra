package monitor

import (
	"context"
	"errors"
	"testing"

	"desktop-ultra/internal/sysmgr"
)

func TestUpdateDrives(t *testing.T) {
	bad := &sysmgr.DriveHealth{State: sysmgr.DriveErrors}
	before := []sysmgr.Drive{{Name: "sda", Serial: "A", Health: bad}, {Name: "sdb", Serial: "B", Health: bad}, {Name: "sdc", Serial: "C", Health: bad}, {Name: "sdd", Serial: "D", Health: bad}}
	// the names moved since the last time
	list := []sysmgr.Drive{{Name: "sdb", Serial: "A"}, {Name: "sda", Serial: "B"}, {Name: "sdc", Serial: "C"}, {Name: "sdd", Serial: "D"}}
	got := updateDrives(context.Background(), list, before, func(_ context.Context, d sysmgr.Drive) (*sysmgr.DriveHealth, error) {
		switch d.Serial {
		case "A":
			return nil, sysmgr.ErrDriveAsleep
		case "B":
			return &sysmgr.DriveHealth{State: sysmgr.DriveOK}, nil
		case "C":
			return nil, errors.New("timeout")
		}
		return nil, sysmgr.ErrNoSmart
	})
	if got[0].Health != bad || !got[0].Asleep {
		t.Errorf("asleep: %+v", got[0])
	}
	if got[1].Health.State != sysmgr.DriveOK {
		t.Errorf("read again: %+v", got[1])
	}
	if got[2].Health != bad || got[2].Asleep {
		t.Errorf("no answer: %+v", got[2])
	}
	if got[3].Health != nil {
		t.Errorf("no SMART: %+v", got[3])
	}
}

func TestDriveAlerts(t *testing.T) {
	health := func(s string) *sysmgr.DriveHealth { return &sysmgr.DriveHealth{State: s} }
	got := driveAlerts([]sysmgr.Drive{
		{Name: "sda", Serial: "A", Model: "WD Red", Health: health(sysmgr.DriveFailing)},
		{Name: "sdb", Health: health(sysmgr.DriveErrors)},
		{Name: "sdc", Health: health(sysmgr.DriveOK)},
		{Name: "sdd"},
	})
	if len(got) != 2 {
		t.Fatalf("%+v", got)
	}
	if got[0].ID != "drive:failing:A" || !got[0].Critical || got[0].Args["name"] != "WD Red (sda)" {
		t.Errorf("%+v", got[0])
	}
	if got[1].ID != "drive:errors:sdb" || got[1].Critical {
		t.Errorf("%+v", got[1])
	}
	r := DefaultRules()
	r.Drives.On = false
	if r.rule(got[0].ID).On {
		t.Error("not under the drives rule")
	}
}
