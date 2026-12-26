package docker

import (
	"regexp"
	"strconv"
)

var exitedRe = regexp.MustCompile(`^Exited \((\d+)\)`)

// Exit tells a container that failed from one someone stopped. Docker keeps
// no trace of who stopped it, and stopping often leaves an exit code that
// isn't 0.
type Exit struct {
	State struct {
		ExitCode  int
		OOMKilled bool
		Error     string
	}
	HostConfig struct{ RestartPolicy struct{ Name string } }
}

// MayHaveFailed is false when the status of the list ("Exited (0) 2 hours
// ago") is enough to rule a failure out. Otherwise, inspect it as an Exit.
func MayHaveFailed(status string) bool {
	m := exitedRe.FindStringSubmatch(status)
	if m == nil {
		return false
	}
	code, _ := strconv.Atoi(m[1])
	return code != 0 && code != 143 // SIGTERM
}

func (e Exit) Failed() bool {
	switch e.HostConfig.RestartPolicy.Name {
	case "always", "unless-stopped":
		// Docker would have started it again, unless it couldn't
		return e.State.Error != ""
	}
	if e.State.Error != "" || e.State.OOMKilled {
		return true
	}
	switch e.State.ExitCode {
	case 0, 130, 137, 143: // SIGINT, SIGKILL (slow to stop) and SIGTERM
		return false
	}
	return true
}
