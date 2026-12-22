package worker

import (
	"bytes"
	"os"
	"strconv"
	"strings"
)

// rootInSession reports whether a process of the shell's session (the shell
// leads it) runs as root: sudo -s, su, a sudo command still running.
func rootInSession(sid int) bool {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return false
	}
	want := strconv.Itoa(sid)
	for _, e := range entries {
		pid := e.Name()
		if pid[0] < '0' || pid[0] > '9' {
			continue
		}
		stat, err := os.ReadFile("/proc/" + pid + "/stat")
		if err != nil {
			continue
		}
		// pid (comm) state ppid pgrp session ...: comm may hold spaces
		i := bytes.LastIndexByte(stat, ')')
		if i < 0 {
			continue
		}
		f := strings.Fields(string(stat[i+1:]))
		if len(f) < 4 || f[3] != want {
			continue
		}
		status, err := os.ReadFile("/proc/" + pid + "/status")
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
