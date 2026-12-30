package server

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestPasswordFromSSHD(t *testing.T) {
	conf := func(lines ...string) string {
		return "port 22\nusepam yes\n" + strings.Join(lines, "\n") + "\npubkeyauthentication yes\n"
	}
	cases := []struct {
		name string
		out  string
		want bool
	}{
		{"keys only", conf("passwordauthentication no", "kbdinteractiveauthentication no"), false},
		{"passwords", conf("passwordauthentication yes", "kbdinteractiveauthentication no"), true},
		{"keyboard-interactive with PAM", conf("passwordauthentication no", "kbdinteractiveauthentication yes"), true},
		{"older OpenSSH", conf("passwordauthentication no", "challengeresponseauthentication yes"), true},
		{"keyboard-interactive without PAM", strings.Replace(conf("passwordauthentication no", "kbdinteractiveauthentication yes"), "usepam yes", "usepam no", 1), false},
		{"key and password both required", conf("passwordauthentication yes", "authenticationmethods publickey,password"), false},
		{"key or password", conf("passwordauthentication yes", "authenticationmethods publickey password"), true},
		{"methods any", conf("passwordauthentication yes", "authenticationmethods any"), true},
		{"password listed but off", conf("passwordauthentication no", "kbdinteractiveauthentication no", "authenticationmethods password"), false},
		{"keyboard-interactive:pam", conf("passwordauthentication no", "kbdinteractiveauthentication yes", "authenticationmethods publickey keyboard-interactive:pam"), true},
	}
	for _, c := range cases {
		if got := passwordFromSSHD(c.out); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}

func TestHello(t *testing.T) {
	for _, c := range []struct {
		cfg  Config
		want string
	}{
		{Config{PasswordSignIn: PasswordSSH, LinkSocket: "/run/x.sock"}, `{"dev":false,"links":true,"passwords":true}`},
		{Config{PasswordSignIn: PasswordNever, LinkSocket: "/run/x.sock"}, `{"dev":false,"links":true,"passwords":false}`},
		{Config{PasswordSignIn: PasswordNever}, `{"dev":false,"links":false,"passwords":false}`},
	} {
		w := httptest.NewRecorder()
		(&server{cfg: c.cfg}).hello(w, httptest.NewRequest("GET", "/api/hello", nil))
		if got := strings.TrimSpace(w.Body.String()); got != c.want {
			t.Errorf("%+v: %s", c.cfg, got)
		}
	}
}

func TestPasswordSignIn(t *testing.T) {
	defer func(f func(context.Context, string, string) (string, error)) { sshdConfig = f }(sshdConfig)
	var asked []string
	reply := func(out string, err error) {
		sshdConfig = func(_ context.Context, user, addr string) (string, error) {
			asked = append(asked, user+"@"+addr)
			return out, err
		}
	}
	s := &server{}
	ctx := context.Background()

	reply("passwordauthentication no\nusepam yes\nkbdinteractiveauthentication no\n", nil)
	if ok, why := s.passwordSignIn(ctx, "ada", "203.0.113.9"); ok || !strings.Contains(why, "SSH accepts no password") {
		t.Errorf("keys-only SSH: %v %q", ok, why)
	}
	if len(asked) != 1 || asked[0] != "ada@203.0.113.9" {
		t.Errorf("sshd asked for %v", asked)
	}
	s.cfg.PasswordSignIn = PasswordAlways
	if ok, _ := s.passwordSignIn(ctx, "ada", "203.0.113.9"); !ok {
		t.Error("always: refused")
	}
	s.cfg.PasswordSignIn = PasswordSSH

	reply("passwordauthentication yes\n", nil)
	if ok, _ := s.passwordSignIn(ctx, "ada", "203.0.113.9"); !ok {
		t.Error("SSH with passwords: refused")
	}
	s.cfg.PasswordSignIn = PasswordNever
	if ok, _ := s.passwordSignIn(ctx, "ada", "203.0.113.9"); ok {
		t.Error("never: allowed")
	}
	s.cfg.PasswordSignIn = ""

	reply("", errNoSSHD)
	if ok, _ := s.passwordSignIn(ctx, "ada", "203.0.113.9"); !ok {
		t.Error("no SSH server: refused")
	}
	reply("", errors.New("Bad configuration option"))
	if ok, why := s.passwordSignIn(ctx, "ada", "203.0.113.9"); ok || !strings.Contains(why, "couldn't be read") {
		t.Errorf("unreadable SSH configuration: %v %q", ok, why)
	}
	if st := sshPasswordState(ctx, "ada", "203.0.113.9"); st != "unknown" {
		t.Errorf("state %q", st)
	}
}

func TestRefusedSignInLooksWrong(t *testing.T) {
	defer func(f func(context.Context, string, string) (string, error)) { sshdConfig = f }(sshdConfig)
	sshdConfig = func(context.Context, string, string) (string, error) {
		return "passwordauthentication no\nusepam yes\nkbdinteractiveauthentication no\n", nil
	}
	s := &server{limiter: newLimiter()}
	r := httptest.NewRequest("POST", "/api/login", strings.NewReader(`{"username":"ada","password":"secret"}`))
	r.Header.Set(csrfHeader, "1")
	w := httptest.NewRecorder()
	start := time.Now()
	s.login(w, r)
	if took := time.Since(start); took < failTime {
		t.Errorf("answered in %v, before %v", took, failTime)
	}
	if w.Code != http.StatusUnauthorized || !strings.Contains(w.Body.String(), "incorrect username or password") {
		t.Errorf("got %d %s, want the wrong-password answer", w.Code, w.Body)
	}
	if strings.Contains(strings.ToLower(w.Body.String()), "ssh") {
		t.Errorf("the answer mentions SSH: %s", w.Body)
	}
}
