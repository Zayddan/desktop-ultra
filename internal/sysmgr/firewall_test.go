package sysmgr

import (
	"slices"
	"testing"
)

func TestParseUfw(t *testing.T) {
	for _, c := range []struct {
		rule                               string
		action, port, proto, from, service string
		out                                bool
	}{
		{"allow 22/tcp", "allow", "22", "tcp", "", "", false},
		{"deny 23", "deny", "23", "", "", "", false},
		{"allow 8000:8100/udp", "allow", "8000:8100", "udp", "", "", false},
		{"allow OpenSSH", "allow", "", "", "", "OpenSSH", false},
		{"allow 'Nginx Full'", "allow", "", "", "", "Nginx Full", false},
		{"deny from 10.0.0.0/8 to any port 5432 proto tcp", "deny", "5432", "tcp", "10.0.0.0/8", "", false},
		{"allow from 10.0.0.0/8 to any app 'Nginx Full'", "allow", "", "", "10.0.0.0/8", "Nginx Full", false},
		{"allow from 192.168.1.2", "allow", "", "", "192.168.1.2", "", false},
		{"limit in on eth0 to any port 22 proto tcp", "limit", "22", "tcp", "", "", false},
		{"allow out 53", "allow", "53", "", "", "", true},
	} {
		r := parseUfw(c.rule)
		if r.Action != c.action || r.Port != c.port || r.Proto != c.proto || r.From != c.from || r.Service != c.service || r.Out != c.out || r.ID != c.rule {
			t.Errorf("%q: %+v", c.rule, r)
		}
	}
}

func TestKeeps(t *testing.T) {
	rules := []FwRule{parseUfw("allow 22/tcp"), parseUfw("allow 80"), parseUfw("allow 8443/tcp"), parseUfw("allow from 10.0.0.0/8 to any port 8443 proto tcp"), parseUfw("allow 22/udp")}
	markKeeps(rules, []int{22, 8443}, nil)
	var keeps []string
	for _, r := range rules {
		if r.Keeps {
			keeps = append(keeps, r.ID)
		}
	}
	// 8443 has two rules: either can go, but not both at once
	if !slices.Equal(keeps, []string{"allow 22/tcp"}) {
		t.Errorf("keeps = %v", keeps)
	}
	all := []FwRule{parseUfw("allow from 1.2.3.4")}
	markKeeps(all, []int{22}, nil)
	if !all[0].Keeps {
		t.Error("a rule for every port keeps 22")
	}
}

func TestUfwApp(t *testing.T) {
	for _, c := range []struct{ info, port, proto string }{
		{"Profile: OpenSSH\nTitle: Secure shell server\nDescription: OpenSSH is a free implementation.\n\nPort:\n  22/tcp", "22", "tcp"},
		{"Profile: Nginx Full\nTitle: Web Server\nDescription: Ports: 80 and 443\n\nPorts:\n  80,443/tcp", "80,443", "tcp"},
		{"Profile: Samba\n\nPorts:\n  137,138/udp\n  139,445/tcp", "137,138,139,445", ""},
		{"Profile: DNS\n\nPort:\n  53", "53", ""},
	} {
		r := FwRule{Action: "allow", Service: "x"}
		r.setPorts(parseUfwApp(c.info))
		if r.Port != c.port || r.Proto != c.proto {
			t.Errorf("%q: %q %q", c.info, r.Port, r.Proto)
		}
	}
	ssh := parseUfw("allow OpenSSH")
	ssh.setPorts(parseUfwApp("Port:\n  22/tcp"))
	rules := []FwRule{ssh, parseUfw("allow 443")}
	markKeeps(rules, []int{443}, []int{22})
	if rules[0].Keeps || !rules[0].SSH || !rules[1].Keeps || rules[1].SSH {
		t.Errorf("SSH can be closed, 443 can't: %+v", rules)
	}
	markKeeps(rules, []int{22, 443}, nil)
	if !rules[0].Keeps {
		t.Errorf("SSH can't be closed through its own tunnel: %+v", rules)
	}
}

func TestSplitQuoted(t *testing.T) {
	got := splitQuoted("allow 'Nginx Full'")
	if !slices.Equal(got, []string{"allow", "Nginx Full"}) {
		t.Errorf("%q", got)
	}
}

func TestFwChangeCheck(t *testing.T) {
	ok := []FwChange{{Port: "80", Action: "allow"}, {Port: "8000:8100", Proto: "tcp", Action: "allow"}, {Port: "5432", Proto: "tcp", From: "10.0.0.0/8", Action: "deny"}}
	bad := []FwChange{{Port: "0", Action: "allow"}, {Port: "70000", Action: "allow"}, {Port: "80; rm", Action: "allow"}, {Port: "8000:8100", Action: "allow"}, {Port: "80", From: "evil", Action: "allow"}, {Port: "80", Action: "reject"}, {Port: "90:80", Proto: "tcp", Action: "allow"}}
	for _, c := range ok {
		if err := c.check(); err != nil {
			t.Errorf("%+v: %v", c, err)
		}
	}
	for _, c := range bad {
		if c.check() == nil {
			t.Errorf("%+v accepted", c)
		}
	}
}

func TestSSHPorts(t *testing.T) {
	conf := "#Port 21\nPort 2222\nport=2223\nListenAddress 0.0.0.0:2224\nListenAddress [::]:2225\nListenAddress 10.0.0.1\nListenAddress ::1\n  Port \"2226\"\n"
	var got []string
	for _, m := range sshPortRE.FindAllStringSubmatch(conf, -1) {
		got = append(got, m[1])
	}
	if want := []string{"2222", "2223", "2224", "2225", "2226"}; !slices.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}
