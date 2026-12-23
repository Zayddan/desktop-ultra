package sysmgr

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type SSHLogin struct {
	Time   int64  `json:"time"` // ms
	User   string `json:"user"`
	From   string `json:"from"`
	Method string `json:"method"`
}

// SSHFailures groups the refused attempts from one address.
type SSHFailures struct {
	From  string   `json:"from"`
	Count int      `json:"count"`
	Last  int64    `json:"last"`
	Users []string `json:"users"`
}

type SSHReport struct {
	Logins   []SSHLogin    `json:"logins"`
	Failures []SSHFailures `json:"failures"`
	Failed   int           `json:"failed"`
	Days     int           `json:"days"`
}

var (
	sshAccepted = regexp.MustCompile(`^Accepted (\S+) for (\S+) from (\S+) port \d+`)
	sshFailed   = regexp.MustCompile(`^Failed (\S+) for (invalid user )?(\S*) from (\S+) port \d+`)
	sshInvalid  = regexp.MustCompile(`^Invalid user (\S*) from (\S+) port \d+`)
)

// parseSSH reads one sshd message. An unknown account is reported once, by
// its "Invalid user" line, not again when its password fails.
func parseSSH(msg string) (ok, failed bool, user, from, method string) {
	if m := sshAccepted.FindStringSubmatch(msg); m != nil {
		return true, false, m[2], m[3], m[1]
	}
	if m := sshInvalid.FindStringSubmatch(msg); m != nil {
		return true, true, m[1], m[2], ""
	}
	if m := sshFailed.FindStringSubmatch(msg); m != nil && m[2] == "" {
		return true, true, m[3], m[4], m[1]
	}
	return false, false, "", "", ""
}

const sshDays = 30

// SSHLogins reads the last month of sshd's journal: who signed in, and who
// tried.
func SSHLogins(ctx context.Context) (*SSHReport, error) {
	// sshd-session: OpenSSH 9.8 and later log the sign-in from a process of its own
	cmd := command(ctx, "journalctl", "-r", "-o", "json", "--output-fields=MESSAGE", "--no-pager",
		"-t", "sshd", "-t", "sshd-session", "--since=-"+strconv.Itoa(sshDays)+"d")
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("journalctl: %w", err)
	}
	defer func() {
		cmd.Process.Kill()
		cmd.Wait()
	}()
	rep := &SSHReport{Logins: []SSHLogin{}, Failures: []SSHFailures{}, Days: sshDays}
	byIP := map[string]*SSHFailures{}
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 64*1024), 1<<20)
	for n := 0; sc.Scan() && n < 500000; n++ {
		var e struct {
			Message string `json:"MESSAGE"`
			Time    string `json:"__REALTIME_TIMESTAMP"`
		}
		if json.Unmarshal(sc.Bytes(), &e) != nil {
			continue
		}
		ok, failed, user, from, method := parseSSH(e.Message)
		if !ok {
			continue
		}
		us, _ := strconv.ParseInt(e.Time, 10, 64)
		at := us / 1000
		if !failed {
			if len(rep.Logins) < 200 {
				rep.Logins = append(rep.Logins, SSHLogin{Time: at, User: user, From: from, Method: method})
			}
			continue
		}
		rep.Failed++
		f := byIP[from]
		if f == nil {
			f = &SSHFailures{From: from, Last: at, Users: []string{}}
			byIP[from] = f
		}
		f.Count++
		if user != "" && len(f.Users) < 6 && !slices.Contains(f.Users, user) {
			f.Users = append(f.Users, user)
		}
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("journalctl: %w", err)
	}
	for _, f := range byIP {
		rep.Failures = append(rep.Failures, *f)
	}
	slices.SortFunc(rep.Failures, func(a, b SSHFailures) int {
		if a.Count != b.Count {
			return b.Count - a.Count
		}
		return strings.Compare(a.From, b.From)
	})
	if len(rep.Failures) > 100 {
		rep.Failures = rep.Failures[:100]
	}
	return rep, nil
}
