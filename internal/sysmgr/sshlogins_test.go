package sysmgr

import "testing"

func TestParseSSH(t *testing.T) {
	for _, c := range []struct {
		msg                string
		ok, failed         bool
		user, from, method string
	}{
		{"Accepted publickey for root from 203.0.113.4 port 50122 ssh2: ED25519 SHA256:abc", true, false, "root", "203.0.113.4", "publickey"},
		{"Accepted keyboard-interactive/pam for ana from 2001:db8::1 port 2222 ssh2", true, false, "ana", "2001:db8::1", "keyboard-interactive/pam"},
		{"Failed password for ana from 198.51.100.7 port 4000 ssh2", true, true, "ana", "198.51.100.7", "password"},
		{"Invalid user admin from 198.51.100.7 port 4001", true, true, "admin", "198.51.100.7", ""},
		{"Failed password for invalid user admin from 198.51.100.7 port 4001 ssh2", false, false, "", "", ""},
		{"Connection closed by 198.51.100.7 port 4001 [preauth]", false, false, "", "", ""},
	} {
		ok, failed, user, from, method := parseSSH(c.msg)
		if ok != c.ok || failed != c.failed || user != c.user || from != c.from || method != c.method {
			t.Errorf("%q: got %v %v %q %q %q", c.msg, ok, failed, user, from, method)
		}
	}
}
