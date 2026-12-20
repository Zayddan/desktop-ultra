//go:build linux && cgo

package auth

import (
	"errors"

	"github.com/msteinert/pam/v2"
)

const Available = true

// Authenticate checks username/password against PAM and verifies the
// account is usable (not expired, not locked).
func Authenticate(service, username, password string) error {
	t, err := pam.StartFunc(service, username, func(s pam.Style, msg string) (string, error) {
		switch s {
		case pam.PromptEchoOff:
			return password, nil
		case pam.PromptEchoOn:
			return username, nil
		case pam.ErrorMsg, pam.TextInfo:
			return "", nil
		}
		return "", errors.New("unsupported PAM conversation")
	})
	if err != nil {
		return err
	}
	defer t.End()

	if err := t.Authenticate(pam.DisallowNullAuthtok); err != nil {
		return err
	}
	return t.AcctMgmt(pam.DisallowNullAuthtok)
}

// CheckAccount runs only PAM's account stage (expiry, access rules), for
// sign-ins that did not go through a password: sign-in links and passkeys.
// An expired password does not block them, like SSH keys.
func CheckAccount(service, username string) error {
	t, err := pam.StartFunc(service, username, func(s pam.Style, msg string) (string, error) {
		switch s {
		case pam.ErrorMsg, pam.TextInfo:
			return "", nil
		}
		return "", errors.New("unexpected PAM prompt")
	})
	if err != nil {
		return err
	}
	defer t.End()
	if err := t.AcctMgmt(pam.Silent); err != nil && !errors.Is(err, pam.ErrNewAuthtokReqd) {
		return err
	}
	return nil
}

// Session is an open PAM session: pam_open_session and pam_setcred, for
// pam_systemd (a logind session), pam_limits, pam_loginuid, pam_wtmpdb
// (`last`)… They act on the calling process, so it must be the process that
// then starts the user's worker, never the daemon itself.
type Session struct{ t *pam.Transaction }

// OpenSession opens username's session, from rhost (the browser's address,
// for the logs), and returns the environment PAM set (XDG_RUNTIME_DIR…).
func OpenSession(service, username, rhost string) (*Session, map[string]string, error) {
	t, err := pam.StartFunc(service, username, func(s pam.Style, msg string) (string, error) {
		switch s {
		case pam.ErrorMsg, pam.TextInfo:
			return "", nil
		}
		return "", errors.New("unexpected PAM prompt")
	})
	if err != nil {
		return nil, nil, err
	}
	t.SetItem(pam.Tty, "desktop-ultra")
	if rhost != "" {
		t.SetItem(pam.Rhost, rhost)
	}
	if err := t.OpenSession(pam.Silent); err != nil {
		t.End()
		return nil, nil, err
	}
	if err := t.SetCred(pam.EstablishCred | pam.Silent); err != nil {
		t.CloseSession(pam.Silent)
		t.End()
		return nil, nil, err
	}
	env, _ := t.GetEnvList()
	return &Session{t}, env, nil
}

func (s *Session) Close() {
	s.t.SetCred(pam.DeleteCred | pam.Silent)
	s.t.CloseSession(pam.Silent)
	s.t.End()
}
