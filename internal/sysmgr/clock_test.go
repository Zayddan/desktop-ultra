package sysmgr

import "testing"

func TestZoneName(t *testing.T) {
	for _, z := range []string{"UTC", "Europe/Paris", "America/Argentina/Buenos_Aires", "Etc/GMT+5", "America/Port-au-Prince"} {
		if !zoneRE.MatchString(z) {
			t.Errorf("%q refused", z)
		}
	}
	for _, z := range []string{"", "../etc/passwd", "Europe/../../x", "/Europe/Paris", "Europe/", "Europe//Paris", "Europe/Paris\n", "-x"} {
		if zoneRE.MatchString(z) {
			t.Errorf("%q accepted", z)
		}
	}
}
