package sysmgr

import (
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"slices"
	"strings"
	"time"
)

// Drive is a physical disk and what it says of its own health (SMART).
type Drive struct {
	Path       string `json:"path"`
	Name       string `json:"name"`
	Model      string `json:"model,omitempty"`
	Serial     string `json:"serial,omitempty"`
	Tran       string `json:"tran,omitempty"`
	Rotational bool   `json:"rotational"`
	Size       uint64 `json:"size"`
	// nil when it was never read: asleep so far, or it doesn't say
	Health *DriveHealth `json:"health,omitempty"`
	Asleep bool         `json:"asleep,omitempty"`
}

// DriveHealth: the values a drive doesn't report are nil.
type DriveHealth struct {
	State string `json:"state"` // ok, worn, errors, failing
	Read  int64  `json:"read"`  // Unix ms
	Temp  *int   `json:"temp,omitempty"`
	Hours *int64 `json:"hours,omitempty"`
	Used  *int   `json:"used,omitempty"` // % of an SSD's rated life, can pass 100
	// sectors it can't read, or replaced by spare ones
	BadSectors *int64 `json:"badSectors,omitempty"`
}

const (
	DriveOK      = "ok"
	DriveWorn    = "worn"
	DriveErrors  = "errors"
	DriveFailing = "failing"
)

// wear from which an SSD should be replaced soon
const wornAt = 90

var (
	ErrDriveAsleep = errors.New("the drive is asleep")
	ErrNoSmart     = errors.New("the drive doesn't report its health")
)

func SmartInstalled() bool {
	_, err := exec.LookPath("smartctl")
	return err == nil
}

// Drives lists the disks that can have a health: not virtual ones, nor empty
// card readers.
func Drives(ctx context.Context) []Drive {
	out := []Drive{}
	for _, d := range BlockDevices(ctx) {
		if d.Type != "disk" || d.Size == 0 || virtualDisk(d) {
			continue
		}
		out = append(out, Drive{
			Path: d.Path, Name: d.Name, Model: strings.TrimSpace(strings.ReplaceAll(d.Model, "_", " ")),
			Serial: d.Serial, Tran: d.Tran, Rotational: d.Rota, Size: d.Size,
		})
	}
	return out
}

func virtualDisk(d BlockDev) bool {
	if d.Tran == "virtio" || d.Tran == "iscsi" {
		return true
	}
	for _, p := range []string{"zram", "vd", "xvd", "nbd", "md", "dm-", "drbd", "rbd", "mmcblk"} {
		if strings.HasPrefix(d.Name, p) {
			return true
		}
	}
	model := strings.ToLower(d.Vendor + " " + d.Model)
	return slices.ContainsFunc([]string{"virtual", "qemu", "vbox", "vmware", "persistentdisk", "amazon elastic"}, func(s string) bool {
		return strings.Contains(model, s)
	})
}

// ReadSmart asks a drive for its health, without waking it up.
func ReadSmart(ctx context.Context, d Drive) (*DriveHealth, error) {
	h, unknownBridge, err := smartctl(ctx, d.Path)
	if unknownBridge {
		// most USB enclosures understand this one
		h, _, err = smartctl(ctx, "-d", "sat", d.Path)
	}
	return h, err
}

func smartctl(ctx context.Context, args ...string) (h *DriveHealth, unknownBridge bool, err error) {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	// its exit status is a set of flags, not a failure: the JSON tells
	out, err := exec.CommandContext(ctx, "smartctl", append([]string{"--json=co", "-n", "standby", "-i", "-H", "-A"}, args...)...).Output()
	if ctx.Err() != nil {
		return nil, false, ctx.Err()
	}
	if len(out) == 0 && err != nil {
		return nil, false, err
	}
	return parseSmart(out, time.Now())
}

type smartJSON struct {
	Smartctl struct {
		Messages []struct{ String, Severity string }
		Output   []string
	}
	SmartStatus *struct{ Passed *bool } `json:"smart_status"`
	Temperature struct{ Current *int }
	PowerOnTime struct{ Hours *int64 } `json:"power_on_time"`
	Endurance   struct {
		Current *int `json:"current_percent"`
	} `json:"endurance_used"`
	ATA *struct {
		Table []struct {
			ID  int
			Raw struct{ Value int64 }
		}
	} `json:"ata_smart_attributes"`
	NVMe *struct {
		CriticalWarning int   `json:"critical_warning"`
		PercentageUsed  *int  `json:"percentage_used"`
		MediaErrors     int64 `json:"media_errors"`
	} `json:"nvme_smart_health_information_log"`
	SCSIDefects *int64 `json:"scsi_grown_defect_list"`
}

func parseSmart(out []byte, now time.Time) (h *DriveHealth, unknownBridge bool, err error) {
	var s smartJSON
	if err := json.Unmarshal(out, &s); err != nil {
		return nil, false, err
	}
	if s.SmartStatus == nil && s.ATA == nil && s.NVMe == nil {
		for _, l := range s.Smartctl.Output {
			if strings.HasPrefix(l, "Device is in ") && strings.Contains(l, " mode") {
				return nil, false, ErrDriveAsleep
			}
		}
		for _, m := range s.Smartctl.Messages {
			if m.Severity == "error" {
				return nil, strings.Contains(m.String, "Unknown USB bridge"), errors.New(m.String)
			}
		}
		return nil, false, ErrNoSmart
	}

	h = &DriveHealth{State: DriveOK, Read: now.UnixMilli(), Temp: s.Temperature.Current, Hours: s.PowerOnTime.Hours, Used: s.Endurance.Current}
	failing := s.SmartStatus != nil && s.SmartStatus.Passed != nil && !*s.SmartStatus.Passed
	switch {
	case s.NVMe != nil:
		// bit 1 is only a temperature out of range
		failing = s.NVMe.CriticalWarning&^2 != 0
		h.Used, h.BadSectors = s.NVMe.PercentageUsed, &s.NVMe.MediaErrors
	case s.ATA != nil:
		var pending, uncorrectable, reallocated int64
		known := false
		for _, a := range s.ATA.Table {
			switch a.ID {
			case 5:
				reallocated, known = a.Raw.Value, true
			case 197:
				pending, known = a.Raw.Value, true
			case 198:
				uncorrectable, known = a.Raw.Value, true
			}
		}
		if known {
			// 197 and 198 count the same sectors
			n := reallocated + max(pending, uncorrectable)
			h.BadSectors = &n
		}
	case s.SCSIDefects != nil:
		h.BadSectors = s.SCSIDefects
	}
	switch {
	case failing:
		h.State = DriveFailing
	case h.BadSectors != nil && *h.BadSectors > 0:
		h.State = DriveErrors
	case h.Used != nil && *h.Used >= wornAt:
		h.State = DriveWorn
	}
	return h, false, nil
}
