// Package sysuser looks up system accounts (including NSS sources such as
// LDAP/SSSD when built with cgo).
package sysuser

import (
	"bufio"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
)

type Info struct {
	Name   string   `json:"name"`
	UID    string   `json:"uid"`
	GID    string   `json:"gid"`
	Groups []string `json:"-"`
	Home   string   `json:"home"`
	Shell  string   `json:"shell"`
	Gecos  string   `json:"fullName"`
}

func Lookup(name string) (*Info, error) {
	u, err := user.Lookup(name)
	if err != nil {
		return nil, err
	}
	groups, _ := u.GroupIds()
	return &Info{
		Name:   u.Username,
		UID:    u.Uid,
		GID:    u.Gid,
		Groups: groups,
		Home:   u.HomeDir,
		Shell:  lookupShell(u.Username),
		Gecos:  strings.Split(u.Name, ",")[0],
	}, nil
}

func Current() (*Info, error) {
	u, err := user.Current()
	if err != nil {
		return nil, err
	}
	return Lookup(u.Username)
}

// CanLogin reports whether the account has an interactive shell.
func (i *Info) CanLogin() bool {
	if runtime.GOOS == "windows" {
		return true
	}
	switch filepath.Base(i.Shell) {
	case "nologin", "false", "":
		return false
	}
	return true
}

func lookupShell(name string) string {
	if runtime.GOOS == "windows" {
		return "powershell.exe"
	}
	if sh := shellFromPasswd(name); sh != "" {
		return sh
	}
	// Accounts from NSS (LDAP, SSSD, ...) are not in /etc/passwd.
	if out, err := exec.Command("getent", "passwd", name).Output(); err == nil {
		if f := strings.Split(strings.TrimSpace(string(out)), ":"); len(f) >= 7 {
			return f[6]
		}
	}
	return "/bin/sh"
}

func shellFromPasswd(name string) string {
	f, err := os.Open("/etc/passwd")
	if err != nil {
		return ""
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Split(sc.Text(), ":")
		if len(fields) >= 7 && fields[0] == name {
			return fields[6]
		}
	}
	return ""
}
