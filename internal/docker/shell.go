package docker

import "os/exec"

// ShellCmd opens a shell in a running container, on the terminal the caller
// gives it: bash when the image has it.
func ShellCmd(name string) *exec.Cmd {
	return exec.Command("docker", "exec", "-it", name, "sh", "-c", "command -v bash >/dev/null && exec bash || exec sh")
}
