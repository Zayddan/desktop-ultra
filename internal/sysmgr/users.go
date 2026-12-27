package sysmgr

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Local accounts and groups. Reading uses /etc/passwd and /etc/group
// (world-readable); /etc/shadow and every change need root and go through
// the admin helper, which runs the distribution's own tools (useradd,
// usermod, chpasswd, groupadd…) so their hooks and policies apply.

type User struct {
	Name     string   `json:"name"`
	UID      int      `json:"uid"`
	GID      int      `json:"gid"`
	FullName string   `json:"fullName"`
	Home     string   `json:"home"`
	Shell    string   `json:"shell"`
	Group    string   `json:"group"`  // primary group name
	Groups   []string `json:"groups"` // supplementary groups
	System   bool     `json:"system"`
	Admin    bool     `json:"admin"` // member of sudo/wheel/admin
	CanLogin bool     `json:"canLogin"`
	// from /etc/shadow (admin only)
	Shadow *ShadowInfo `json:"shadow,omitempty"`
}

type ShadowInfo struct {
	Password    string `json:"password"`              // "set", "none" or "locked"
	Disabled    bool   `json:"disabled"`              // account expired: no sign-in at all
	LastChanged string `json:"lastChanged,omitempty"` // YYYY-MM-DD
}

type Group struct {
	Name    string   `json:"name"`
	GID     int      `json:"gid"`
	Members []string `json:"members"` // supplementary members
	Primary []string `json:"primary"` // users whose primary group it is
	System  bool     `json:"system"`
}

var (
	nameRE  = regexp.MustCompile(`^[a-z_][a-z0-9_-]{0,31}$`)
	adminGr = []string{"sudo", "wheel", "admin"}
)

// ValidName checks a user or group name (the portable subset).
func ValidName(s string) bool { return nameRE.MatchString(s) }

// loginDefs reads UID_MIN (first regular user id), 1000 by default.
func uidMin() int {
	b, err := os.ReadFile("/etc/login.defs")
	if err != nil {
		return 1000
	}
	for line := range strings.SplitSeq(string(b), "\n") {
		fs := strings.Fields(line)
		if len(fs) == 2 && fs[0] == "UID_MIN" {
			if n, err := strconv.Atoi(fs[1]); err == nil {
				return n
			}
		}
	}
	return 1000
}

func readColonFile(path string, minFields int) ([][]string, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var out [][]string
	for _, line := range strings.Split(string(b), "\n") {
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		f := strings.Split(line, ":")
		if len(f) >= minFields {
			out = append(out, f)
		}
	}
	return out, nil
}

func shells() map[string]bool {
	m := map[string]bool{}
	b, _ := os.ReadFile("/etc/shells")
	for _, l := range strings.Split(string(b), "\n") {
		l = strings.TrimSpace(l)
		if strings.HasPrefix(l, "/") {
			m[l] = true
		}
	}
	return m
}

// Shells lists the login shells allowed on this system (/etc/shells).
func Shells() []string {
	var out []string
	for s := range shells() {
		out = append(out, s)
	}
	sort.Strings(out)
	return out
}

// AdminGroup is the group that grants sudo here ("sudo" on Debian, "wheel"
// on RHEL…), or "" if none exists.
func AdminGroup() string {
	groups, _ := readColonFile("/etc/group", 4)
	have := map[string]bool{}
	for _, g := range groups {
		have[g[0]] = true
	}
	for _, n := range adminGr {
		if have[n] {
			return n
		}
	}
	return ""
}

func Accounts() ([]User, []Group, error) {
	pw, err := readColonFile("/etc/passwd", 7)
	if err != nil {
		return nil, nil, err
	}
	gr, err := readColonFile("/etc/group", 4)
	if err != nil {
		return nil, nil, err
	}
	min := uidMin()
	gname := map[int]string{}
	supp := map[string][]string{} // user -> groups
	var groups []Group
	byName := map[string]*Group{}
	for _, g := range gr {
		gid, _ := strconv.Atoi(g[2])
		gname[gid] = g[0]
		var members []string
		for _, m := range strings.Split(g[3], ",") {
			if m = strings.TrimSpace(m); m != "" {
				members = append(members, m)
				supp[m] = append(supp[m], g[0])
			}
		}
		groups = append(groups, Group{Name: g[0], GID: gid, Members: members, System: gid < min && gid != 100})
	}
	for i := range groups {
		byName[groups[i].Name] = &groups[i]
	}
	okShell := shells()
	var users []User
	for _, p := range pw {
		uid, _ := strconv.Atoi(p[2])
		gid, _ := strconv.Atoi(p[3])
		u := User{
			Name: p[0], UID: uid, GID: gid, FullName: strings.Split(p[4], ",")[0],
			Home: p[5], Shell: p[6], Group: gname[gid], Groups: supp[p[0]],
			System: uid < min || uid == 65534,
		}
		u.CanLogin = okShell[u.Shell] && !strings.HasSuffix(u.Shell, "/nologin") && !strings.HasSuffix(u.Shell, "/false")
		for _, g := range u.Groups {
			for _, a := range adminGr {
				if g == a {
					u.Admin = true
				}
			}
		}
		if u.Groups == nil {
			u.Groups = []string{}
		}
		if g := byName[u.Group]; g != nil {
			g.Primary = append(g.Primary, u.Name)
		}
		users = append(users, u)
	}
	for i := range groups {
		if groups[i].Members == nil {
			groups[i].Members = []string{}
		}
		if groups[i].Primary == nil {
			groups[i].Primary = []string{}
		}
		sort.Strings(groups[i].Members)
	}
	return users, groups, nil
}

func contains(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}

// ShadowAll reads /etc/shadow (root): password state per user.
func ShadowAll() (map[string]ShadowInfo, error) {
	rows, err := readColonFile("/etc/shadow", 8)
	if err != nil {
		return nil, err
	}
	today := int(time.Now().Unix() / 86400)
	out := map[string]ShadowInfo{}
	for _, r := range rows {
		var s ShadowInfo
		switch h := r[1]; {
		case h == "":
			s.Password = "none"
		case strings.HasPrefix(h, "!") || strings.HasPrefix(h, "*"):
			s.Password = "locked"
		default:
			s.Password = "set"
		}
		if d, err := strconv.Atoi(r[2]); err == nil && d > 0 {
			s.LastChanged = time.Unix(int64(d)*86400, 0).UTC().Format("2006-01-02")
		}
		if e, err := strconv.Atoi(r[7]); err == nil && e > 0 && e <= today {
			s.Disabled = true
		}
		out[r[0]] = s
	}
	return out, nil
}

type UserSpec struct {
	Name     string `json:"name"`
	FullName string `json:"fullName"`
	Shell    string `json:"shell"`
	Password string `json:"password"`
	Admin    bool   `json:"admin"`
}

// UserChange edits an account; nil fields are left alone.
type UserChange struct {
	Name     string    `json:"name"`
	FullName *string   `json:"fullName,omitempty"`
	Shell    *string   `json:"shell,omitempty"`
	Groups   *[]string `json:"groups,omitempty"` // full supplementary list
	Password *string   `json:"password,omitempty"`
	Disabled *bool     `json:"disabled,omitempty"`
}

func runTool(ctx context.Context, stdin string, name string, args ...string) error {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	if stdin != "" {
		cmd.Stdin = strings.NewReader(stdin)
	}
	out, err := cmd.CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		// "useradd: user 'x' already exists" -> "user 'x' already exists"
		msg = strings.TrimPrefix(msg, name+": ")
		return errors.New(msg)
	}
	return nil
}

func checkFullName(s string) error {
	if len(s) > 100 || strings.ContainsAny(s, ":,\n\r\x00") {
		return errors.New("the full name can't contain : , or line breaks")
	}
	return nil
}

func checkPassword(p string) error {
	if p == "" || len(p) > 1024 || strings.ContainsAny(p, "\n\r\x00") {
		return errors.New("invalid password")
	}
	return nil
}

func checkShell(s string) error {
	if !shells()[s] && s != "/usr/sbin/nologin" && s != "/sbin/nologin" && s != "/bin/false" {
		return fmt.Errorf("%s is not a login shell listed in /etc/shells", s)
	}
	return nil
}

func lookupUser(name string) (*User, error) {
	if !ValidName(name) {
		return nil, errors.New("invalid user name")
	}
	users, _, err := Accounts()
	if err != nil {
		return nil, err
	}
	for i := range users {
		if users[i].Name == name {
			return &users[i], nil
		}
	}
	return nil, fmt.Errorf("no user %q", name)
}

func checkGroups(list []string) error {
	_, groups, err := Accounts()
	if err != nil {
		return err
	}
	have := map[string]bool{}
	for _, g := range groups {
		have[g.Name] = true
	}
	for _, g := range list {
		if !have[g] {
			return fmt.Errorf("no group %q", g)
		}
	}
	return nil
}

// CreateUser adds an account with a home folder.
func CreateUser(ctx context.Context, s UserSpec) error {
	if !ValidName(s.Name) {
		return errors.New("user names use lowercase letters, digits, - and _, and start with a letter")
	}
	if err := checkFullName(s.FullName); err != nil {
		return err
	}
	if s.Shell == "" {
		s.Shell = "/bin/bash"
		if !shells()[s.Shell] {
			s.Shell = "/bin/sh"
		}
	}
	if err := checkShell(s.Shell); err != nil {
		return err
	}
	args := []string{"-m", "-s", s.Shell, "-c", s.FullName}
	if s.Admin {
		g := AdminGroup()
		if g == "" {
			return errors.New("this system has no sudo or wheel group")
		}
		args = append(args, "-G", g)
	}
	if s.Password != "" {
		if err := checkPassword(s.Password); err != nil {
			return err
		}
	}
	if err := runTool(ctx, "", "useradd", append(args, "--", s.Name)...); err != nil {
		return err
	}
	if s.Password != "" {
		if err := runTool(ctx, s.Name+":"+s.Password+"\n", "chpasswd"); err != nil {
			return fmt.Errorf("the account was created, but its password wasn't set: %w", err)
		}
	}
	return nil
}

// ChangeUser applies the non-nil fields of c.
func ChangeUser(ctx context.Context, c UserChange) error {
	u, err := lookupUser(c.Name)
	if err != nil {
		return err
	}
	if u.UID == 0 && (c.Disabled != nil || c.Shell != nil) {
		return errors.New("root can't be disabled or have its shell changed here")
	}
	var args []string
	if c.FullName != nil {
		if err := checkFullName(*c.FullName); err != nil {
			return err
		}
		args = append(args, "-c", *c.FullName)
	}
	if c.Shell != nil {
		if err := checkShell(*c.Shell); err != nil {
			return err
		}
		args = append(args, "-s", *c.Shell)
	}
	if c.Groups != nil {
		if err := checkGroups(*c.Groups); err != nil {
			return err
		}
		args = append(args, "-G", strings.Join(*c.Groups, ","))
	}
	if c.Disabled != nil {
		if *c.Disabled {
			args = append(args, "-e", "1") // expired: PAM refuses every sign-in, SSH keys included
		} else {
			args = append(args, "-e", "")
		}
	}
	if len(args) > 0 {
		if err := runTool(ctx, "", "usermod", append(args, "--", c.Name)...); err != nil {
			return err
		}
	}
	if c.Password != nil {
		if err := checkPassword(*c.Password); err != nil {
			return err
		}
		return runTool(ctx, c.Name+":"+*c.Password+"\n", "chpasswd")
	}
	return nil
}

// DeleteUser removes an account (and its home folder with removeHome).
func DeleteUser(ctx context.Context, name string, removeHome bool) error {
	u, err := lookupUser(name)
	if err != nil {
		return err
	}
	if u.UID < uidMin() {
		return errors.New("system accounts can't be deleted here")
	}
	args := []string{}
	if removeHome {
		args = append(args, "-r")
	}
	return runTool(ctx, "", "userdel", append(args, "--", name)...)
}

func CreateGroup(ctx context.Context, name string) error {
	if !ValidName(name) {
		return errors.New("group names use lowercase letters, digits, - and _, and start with a letter")
	}
	return runTool(ctx, "", "groupadd", "--", name)
}

// DeleteGroup removes a regular group.
func DeleteGroup(ctx context.Context, name string) error {
	if !ValidName(name) {
		return errors.New("invalid group name")
	}
	_, groups, err := Accounts()
	if err != nil {
		return err
	}
	for _, g := range groups {
		if g.Name == name && g.System {
			return errors.New("system groups can't be deleted here")
		}
	}
	return runTool(ctx, "", "groupdel", "--", name)
}

// SetGroupMembers replaces a group's supplementary members.
func SetGroupMembers(ctx context.Context, name string, members []string) error {
	if !ValidName(name) {
		return errors.New("invalid group name")
	}
	users, _, err := Accounts()
	if err != nil {
		return err
	}
	have := map[string]bool{}
	for _, u := range users {
		have[u.Name] = true
	}
	for _, m := range members {
		if !have[m] {
			return fmt.Errorf("no user %q", m)
		}
	}
	return runTool(ctx, "", "gpasswd", "-M", strings.Join(members, ","), name)
}
