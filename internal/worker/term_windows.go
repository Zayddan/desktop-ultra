//go:build windows

package worker

import (
	"errors"
	"os/exec"
)

var errNoPTY = errors.New("terminals are not available on Windows (run the server on Linux, e.g. with docker compose)")

// Terminals need a Unix PTY; on Windows (dev only) they are unavailable.
func startPTY(Env, string, uint16, uint16) (ptySession, error) {
	return nil, errNoPTY
}

func startCmd(*exec.Cmd, uint16, uint16) (ptySession, error) { return nil, errNoPTY }

func rootPTY(uint16, uint16, func(string) error) (ptySession, error) { return nil, errNoPTY }
