package sysmgr

import (
	"bufio"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

const zoneinfo = "/usr/share/zoneinfo"

// Clock is the server's time and time zone.
type Clock struct {
	Zone   string `json:"zone"`   // IANA name, e.g. "Europe/Paris"
	Abbr   string `json:"abbr"`   // "CET"
	Offset int    `json:"offset"` // seconds east of UTC, now
	Now    int64  `json:"now"`    // Unix milliseconds
	// whether the time is kept right by a time server; nil when unknown
	NTP    *bool `json:"ntp,omitempty"`
	Synced *bool `json:"synced,omitempty"`
}

func ServerClock(ctx context.Context) Clock {
	c := Clock{Zone: currentZone(ctx)}
	loc, err := time.LoadLocation(c.Zone)
	if err != nil {
		loc = time.Local
	}
	now := time.Now()
	c.Now = now.UnixMilli()
	c.Abbr, c.Offset = now.In(loc).Zone()
	if hasTimedatectl() {
		c.NTP = timedateBool(ctx, "NTP")
		c.Synced = timedateBool(ctx, "NTPSynchronized")
	}
	return c
}

func hasTimedatectl() bool {
	_, err := exec.LookPath("timedatectl")
	return err == nil && systemdRunning()
}

func timedateBool(ctx context.Context, prop string) *bool {
	b, err := exec.CommandContext(ctx, "timedatectl", "show", "-p", prop, "--value").Output()
	if err != nil {
		return nil
	}
	v := strings.TrimSpace(string(b)) == "yes"
	return &v
}

func currentZone(ctx context.Context) string {
	if hasTimedatectl() {
		if b, err := exec.CommandContext(ctx, "timedatectl", "show", "-p", "Timezone", "--value").Output(); err == nil {
			if z := strings.TrimSpace(string(b)); z != "" {
				return z
			}
		}
	}
	// /etc/localtime links to /usr/share/zoneinfo/Europe/Paris
	if t, err := filepath.EvalSymlinks("/etc/localtime"); err == nil {
		if i := strings.Index(t, "/zoneinfo/"); i >= 0 {
			return strings.TrimPrefix(t[i+len("/zoneinfo/"):], "posix/")
		}
	}
	if b, err := os.ReadFile("/etc/timezone"); err == nil {
		if z := strings.TrimSpace(string(b)); z != "" {
			return z
		}
	}
	return "UTC"
}

// TimeZones lists the zones the server knows, sorted.
func TimeZones(ctx context.Context) []string {
	if hasTimedatectl() {
		if b, err := exec.CommandContext(ctx, "timedatectl", "list-timezones").Output(); err == nil {
			if z := strings.Fields(string(b)); len(z) > 0 {
				return z
			}
		}
	}
	// without systemd: the zones in tzdata's own index, plus UTC
	zones := []string{"UTC"}
	f, err := os.Open(filepath.Join(zoneinfo, "tzdata.zi"))
	if err != nil {
		return zones
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		// "Z Europe/Paris …" is a zone, "L Europe/Paris Europe/Monaco" a link
		switch fs := strings.Fields(sc.Text()); {
		case len(fs) >= 2 && fs[0] == "Z":
			zones = append(zones, fs[1])
		case len(fs) >= 3 && fs[0] == "L":
			zones = append(zones, fs[2])
		}
	}
	slices.Sort(zones)
	return slices.Compact(zones)
}

var zoneRE = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+)*$`)

func SetTimeZone(ctx context.Context, zone string) error {
	if !zoneRE.MatchString(zone) || !slices.Contains(TimeZones(ctx), zone) {
		return errors.New("unknown time zone: " + zone)
	}
	if hasTimedatectl() {
		return runTool(ctx, "", "timedatectl", "set-timezone", zone)
	}
	target := filepath.Join(zoneinfo, zone)
	if _, err := os.Stat(target); err != nil {
		return errors.New("unknown time zone: " + zone)
	}
	// replace the link in one step, so /etc/localtime never goes missing
	tmp := "/etc/.localtime.desktop-ultra"
	os.Remove(tmp)
	if err := os.Symlink(target, tmp); err != nil {
		return err
	}
	if err := os.Rename(tmp, "/etc/localtime"); err != nil {
		os.Remove(tmp)
		return err
	}
	if _, err := os.Stat("/etc/timezone"); err == nil {
		return os.WriteFile("/etc/timezone", []byte(zone+"\n"), 0o644)
	}
	return nil
}
