package worker

import (
	"bytes"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

type procStat struct {
	pid, ppid, sid int
	name           string // cut at 15 characters by the kernel
	zombie         bool
}

func procStats() []procStat {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return nil
	}
	var out []procStat
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil {
			continue
		}
		stat, err := os.ReadFile("/proc/" + e.Name() + "/stat")
		if err != nil {
			continue
		}
		// pid (name) state ppid pgrp session ...: the name may hold spaces
		open, end := bytes.IndexByte(stat, '('), bytes.LastIndexByte(stat, ')')
		if open < 0 || end < open {
			continue
		}
		f := strings.Fields(string(stat[end+1:]))
		if len(f) < 4 {
			continue
		}
		ppid, _ := strconv.Atoi(f[1])
		sid, _ := strconv.Atoi(f[3])
		out = append(out, procStat{pid: pid, ppid: ppid, sid: sid, name: string(stat[open+1 : end]), zombie: f[0] == "Z"})
	}
	return out
}

// rootInSession reports whether a process of the shell's session (the shell
// leads it) runs as root: sudo -s, su, a sudo command still running.
func rootInSession(sid int) bool {
	for _, p := range procStats() {
		if p.sid != sid {
			continue
		}
		status, err := os.ReadFile("/proc/" + strconv.Itoa(p.pid) + "/status")
		if err != nil {
			continue
		}
		for _, line := range strings.Split(string(status), "\n") {
			if uids, ok := strings.CutPrefix(line, "Uid:"); ok {
				u := strings.Fields(uids)
				if len(u) >= 2 && (u[0] == "0" || u[1] == "0") {
					return true
				}
				break
			}
		}
	}
	return false
}

// commandRunning reports whether the shell, or anything it started, is a
// command that ends by itself. It follows parents, not the session: sudo may
// run its command in a terminal, and so a session, of its own.
func commandRunning(shell int) bool {
	children := map[int][]procStat{}
	var next []procStat
	for _, p := range procStats() {
		if p.pid == shell {
			next = append(next, p)
		}
		children[p.ppid] = append(children[p.ppid], p)
	}
	for len(next) > 0 {
		p := next[0]
		next = append(next[1:], children[p.pid]...)
		if p.zombie {
			continue
		}
		b, _ := os.ReadFile("/proc/" + strconv.Itoa(p.pid) + "/cmdline")
		if !waitsForUser(p.name, strings.Split(strings.TrimRight(string(b), "\x00"), "\x00")) {
			return true
		}
	}
	return false
}

var (
	shellNames = []string{"sh", "bash", "dash", "ash", "zsh", "fish", "ksh", "mksh", "tcsh", "csh", "nu"}
	// what they run is a process of its own
	wrapperNames = []string{"sudo", "su", "doas"}
	// left open, these never end
	openNames = []string{
		"vi", "vim", "nvim", "nano", "emacs", "less", "more", "man", "pager",
		"top", "htop", "btop", "watch", "tail", "journalctl",
		"ssh", "mosh-client", "screen", "mysql", "mariadb", "psql", "sqlite3", "redis-cli",
	}
)

// waitsForUser: a shell at its prompt, an editor, a remote shell... rather
// than a command to let finish.
func waitsForUser(name string, args []string) bool {
	// vim.basic, "tmux: client"
	base, _, _ := strings.Cut(name, ".")
	switch {
	case slices.Contains(wrapperNames, name), slices.Contains(openNames, base), strings.HasPrefix(name, "tmux"):
		return true
	case name == "docker" || name == "podman":
		return slices.ContainsFunc(args, func(a string) bool {
			return a == "--tty" || a == "-t" || a == "-it" || a == "-ti"
		})
	}
	if len(args) == 0 || !slices.Contains(shellNames, strings.TrimPrefix(filepath.Base(args[0]), "-")) {
		return false
	}
	// a script or -c is a command
	for _, a := range args[1:] {
		if !strings.HasPrefix(a, "-") || (!strings.HasPrefix(a, "--") && strings.Contains(a, "c")) {
			return false
		}
	}
	return true
}
