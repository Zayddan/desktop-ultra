//go:build !linux

package spawn

import (
	"errors"
	"fmt"
	"os"

	"desktop-ultra/internal/sysuser"
)

const Supported = false

var PAMService = "desktop-ultra"

// Start is only implemented on Linux. Use -dev elsewhere.
func Start(u *sysuser.Info, runDir, rhost string) (Worker, error) {
	return nil, errors.New("per-user workers are only supported on Linux")
}

func SessionMain() {
	fmt.Fprintln(os.Stderr, "desktop-ultra session only runs on Linux")
	os.Exit(2)
}
