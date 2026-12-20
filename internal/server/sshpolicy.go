package server

import (
	"context"
	"errors"
	"log"
	"net/netip"
	"os"
	"os/exec"
	"strings"
	"time"
)

// Password sign-in follows SSH by default. A server where SSH takes keys
// only often still has passwords (for sudo): without this, installing
// Desktop Ultra would quietly open a password sign-in from the network that
// the administrator had closed for SSH.
//
// sshd itself is asked, for the account and the address signing in
// (sshd -T -C), so its Include files and Match blocks count.

const (
	PasswordSSH    = "ssh"
	PasswordAlways = "always"
	PasswordNever  = "never"
)

var errNoSSHD = errors.New("no SSH server installed")

var sshdPaths = []string{"/usr/sbin/sshd", "/usr/local/sbin/sshd", "/sbin/sshd"}

// sshdConfig prints sshd's settings as they apply to user connecting from
// addr. A variable, for tests.
var sshdConfig = func(ctx context.Context, user, addr string) (string, error) {
	bin := ""
	for _, p := range sshdPaths {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			bin = p
			break
		}
	}
	if bin == "" {
		return "", errNoSSHD
	}
	if a, err := netip.ParseAddr(addr); err != nil {
		addr = "0.0.0.0"
	} else {
		addr = a.Unmap().String()
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	run := func() ([]byte, error) {
		cmd := exec.CommandContext(ctx, bin, "-T", "-C", "user="+user+",host="+addr+",addr="+addr)
		cmd.Env = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL=C"}
		return cmd.CombinedOutput()
	}
	out, err := run()
	// with socket activation (Ubuntu 22.10+), /run/sshd only exists once
	// someone has connected over SSH since boot, and sshd -T refuses to run
	// without it: create it as ssh.service would
	if err != nil && strings.Contains(string(out), "privilege separation directory") {
		if os.Mkdir("/run/sshd", 0o755) == nil {
			out, err = run()
		}
	}
	if err != nil {
		return "", errors.New(strings.TrimSpace(firstLine(string(out))) + " (" + err.Error() + ")")
	}
	return string(out), nil
}

func firstLine(s string) string {
	l, _, _ := strings.Cut(s, "\n")
	return l
}

// passwordFromSSHD reads sshd -T output: would a password alone let this
// account in? Through PasswordAuthentication, or through keyboard-interactive
// with PAM (which asks for the same password), and only if
// AuthenticationMethods doesn't also require a key.
func passwordFromSSHD(out string) bool {
	opts := map[string]string{}
	for _, line := range strings.Split(out, "\n") {
		k, v, ok := strings.Cut(strings.TrimSpace(line), " ")
		if ok {
			opts[strings.ToLower(k)] = strings.TrimSpace(v)
		}
	}
	kbd := opts["kbdinteractiveauthentication"]
	if kbd == "" { // OpenSSH before 8.7
		kbd = opts["challengeresponseauthentication"]
	}
	password := opts["passwordauthentication"] == "yes"
	interactive := kbd == "yes" && opts["usepam"] == "yes"
	if !password && !interactive {
		return false
	}
	methods := opts["authenticationmethods"]
	if methods == "" || methods == "any" {
		return true
	}
	// lists of methods that must all succeed: one made of a password alone
	for _, chain := range strings.Fields(methods) {
		if (chain == "password" && password) || ((chain == "keyboard-interactive" || strings.HasPrefix(chain, "keyboard-interactive:")) && interactive) {
			return true
		}
	}
	return false
}

// passwordSignIn tells whether user may sign in with a password from addr;
// why explains a refusal, for the sign-in screen.
func (s *server) passwordSignIn(ctx context.Context, user, addr string) (ok bool, why string) {
	switch s.cfg.PasswordSignIn {
	case PasswordAlways:
		return true, ""
	case PasswordNever:
		return false, "password sign-in is turned off on this server"
	}
	out, err := sshdConfig(ctx, user, addr)
	switch {
	case errors.Is(err, errNoSSHD):
		return true, ""
	case err != nil:
		// refuse rather than reopen what SSH may have closed: passkeys and
		// sign-in links still work, and Settings can choose "always"
		log.Printf("password sign-in for %q refused: couldn't read the SSH configuration: %v", user, err)
		return false, "password sign-in follows SSH here, and its configuration couldn't be read"
	case !passwordFromSSHD(out):
		return false, "SSH accepts no password from this account, so Desktop Ultra doesn't either"
	}
	return true, ""
}

// sshPasswordState is what SSH says for user, for the Settings app: "yes",
// "no", "none" (no SSH server) or "unknown" (its configuration can't be read).
func sshPasswordState(ctx context.Context, user, addr string) string {
	out, err := sshdConfig(ctx, user, addr)
	switch {
	case errors.Is(err, errNoSSHD):
		return "none"
	case err != nil:
		return "unknown"
	case passwordFromSSHD(out):
		return "yes"
	}
	return "no"
}
