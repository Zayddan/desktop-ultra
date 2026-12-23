package sysmgr

import (
	"errors"
	"testing"
	"time"
)

func TestParseSmart(t *testing.T) {
	ata := func(passed, attrs string) string {
		return `{"smart_status":{"passed":` + passed + `},"temperature":{"current":34},"power_on_time":{"hours":20000},"ata_smart_attributes":{"table":[` + attrs + `]}}`
	}
	nvme := func(warning, used, errs string) string {
		return `{"smart_status":{"passed":` + map[bool]string{true: "true", false: "false"}[warning == "0"] + `},"nvme_smart_health_information_log":{"critical_warning":` + warning + `,"percentage_used":` + used + `,"media_errors":` + errs + `}}`
	}
	for name, c := range map[string]struct {
		json, state string
		bad         int64
	}{
		"healthy":            {ata("true", `{"id":5,"raw":{"value":0}},{"id":197,"raw":{"value":0}}`), DriveOK, 0},
		"bad sectors":        {ata("true", `{"id":5,"raw":{"value":8}},{"id":197,"raw":{"value":2}},{"id":198,"raw":{"value":2}}`), DriveErrors, 10},
		"failing":            {ata("false", `{"id":5,"raw":{"value":900}}`), DriveFailing, 900},
		"nvme":               {nvme("0", "4", "0"), DriveOK, 0},
		"nvme worn":          {nvme("0", "103", "0"), DriveWorn, 0},
		"nvme too hot":       {nvme("2", "4", "0"), DriveOK, 0},
		"nvme out of spares": {nvme("1", "50", "0"), DriveFailing, 0},
		"nvme errors":        {nvme("0", "4", "3"), DriveErrors, 3},
	} {
		h, _, err := parseSmart([]byte(c.json), time.Now())
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		if h.State != c.state || h.BadSectors == nil || *h.BadSectors != c.bad {
			t.Errorf("%s: %+v", name, h)
		}
	}

	if _, _, err := parseSmart([]byte(`{"smartctl":{"output":["Device is in STANDBY mode, exit(2)"],"exit_status":2}}`), time.Now()); !errors.Is(err, ErrDriveAsleep) {
		t.Errorf("asleep: %v", err)
	}
	if _, _, err := parseSmart([]byte(`{"smartctl":{"output":["Vendor: Msft"],"exit_status":2}}`), time.Now()); !errors.Is(err, ErrNoSmart) {
		t.Errorf("no SMART: %v", err)
	}
	if _, bridge, err := parseSmart([]byte(`{"smartctl":{"messages":[{"string":"/dev/sdb: Unknown USB bridge [0x1234:0x5678 (0x100)]","severity":"error"}]}}`), time.Now()); !bridge || err == nil {
		t.Errorf("USB bridge: %v %v", bridge, err)
	}
}

func TestVirtualDisk(t *testing.T) {
	for _, c := range []struct {
		d    BlockDev
		want bool
	}{
		{BlockDev{Name: "sda", Tran: "sata", Model: "WDC WD40EFRX"}, false},
		{BlockDev{Name: "nvme0n1", Tran: "nvme", Model: "Samsung SSD 980"}, false},
		{BlockDev{Name: "sda", Vendor: "QEMU", Model: "QEMU HARDDISK"}, true},
		{BlockDev{Name: "sdb", Model: "Virtual Disk"}, true},
		{BlockDev{Name: "vda", Tran: "virtio"}, true},
		{BlockDev{Name: "zram0"}, true},
	} {
		if got := virtualDisk(c.d); got != c.want {
			t.Errorf("%s %s: %v", c.d.Name, c.d.Model, got)
		}
	}
}
