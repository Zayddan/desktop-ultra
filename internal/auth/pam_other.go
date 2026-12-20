//go:build !(linux && cgo)

package auth

import "errors"

const Available = false

// Authenticate always fails: this build has no PAM support (non-Linux or
// CGO disabled). Use -dev for local development.
func Authenticate(service, username, password string) error {
	return errors.New("PAM support not compiled in (build on Linux with CGO_ENABLED=1)")
}

// CheckAccount has nothing to check without PAM (only -dev runs here).
func CheckAccount(service, username string) error { return nil }

type Session struct{}

func OpenSession(service, username, rhost string) (*Session, map[string]string, error) {
	return nil, nil, errors.New("PAM support not compiled in")
}

func (s *Session) Close() {}
