//go:build unix

package docker

import (
	"os"
	"strings"
	"testing"

	"github.com/creack/pty"
)

func TestStartShellRefusesOtherTerminals(t *testing.T) {
	for _, tty := range []string{"", "/dev/null", "/dev/tty", "/dev/pts/../sda", "/dev/pts/ptmx", "/etc/passwd"} {
		if err := StartShell("web", tty, uint32(os.Getuid())); err == nil || err.Error() != "not a terminal" {
			t.Errorf("%q: %v", tty, err)
		}
	}
	m, s, err := pty.Open()
	if err != nil {
		t.Skip(err)
	}
	defer m.Close()
	defer s.Close()
	if err := StartShell("web", s.Name(), uint32(os.Getuid())+1); err == nil || !strings.Contains(err.Error(), "another account") {
		t.Errorf("someone else's terminal: %v", err)
	}
}
