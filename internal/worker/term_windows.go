//go:build windows

package worker

import "errors"

// Terminals need a Unix PTY; on Windows (dev only) they are unavailable.
func startPTY(Env, string, uint16, uint16) (ptySession, error) {
	return nil, errors.New("terminals are not available on Windows (run the server on Linux, e.g. with docker compose)")
}
