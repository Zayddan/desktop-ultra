package docker

import (
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

// Compose projects: the docker compose command, run by the worker itself
// (docker group) or as root through the administrative helper.

type ComposeProject struct {
	Name string `json:"name"` // com.docker.compose.project
	Dir  string `json:"dir"`  // its folder: relative paths in the file start there
	File string `json:"file"` // its compose file, absolute (default: Dir/compose.yaml)
}

var projectNameRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,62}$`)

func ValidProjectName(name string) bool { return projectNameRe.MatchString(name) }

var ComposeActions = map[string][]string{
	"up":       {"up", "--detach", "--remove-orphans"},
	"update":   {"up", "--detach", "--remove-orphans", "--pull", "always"},
	"redeploy": {"up", "--detach", "--remove-orphans", "--force-recreate"},
	"down":     {"down", "--remove-orphans"},
	"pull":     {"pull"},
	"restart":  {"restart"},
	"stop":     {"stop"},
}

// Check cleans the paths and checks the project: an existing folder, a
// compose file in it or named by an absolute path.
func (p *ComposeProject) Check() error {
	if !ValidProjectName(p.Name) {
		return errors.New("invalid project name: lowercase letters, digits, - and _")
	}
	if !filepath.IsAbs(p.Dir) || strings.ContainsRune(p.Dir, 0) {
		return errors.New("the project's folder must be an absolute path")
	}
	p.Dir = filepath.Clean(p.Dir)
	if p.File == "" {
		p.File = "compose.yaml"
	}
	if strings.ContainsRune(p.File, 0) {
		return errors.New("invalid compose file")
	}
	if !filepath.IsAbs(p.File) {
		p.File = filepath.Join(p.Dir, p.File)
	}
	p.File = filepath.Clean(p.File)
	if st, err := os.Stat(p.Dir); err != nil || !st.IsDir() {
		return errors.New("the project's folder " + p.Dir + " doesn't exist")
	}
	return nil
}

// ComposeArgv is the command for an action on a checked project ("-" as the
// file reads it from stdin, to check a file before saving it).
func ComposeArgv(p ComposeProject, file string, action ...string) []string {
	return append([]string{
		"docker", "compose", "--progress", "plain", "--ansi", "never",
		"--project-name", p.Name, "--project-directory", p.Dir, "--file", file,
	}, action...)
}

// ComposeUnit is the systemd unit a project's job runs in (as root).
func ComposeUnit(name string) string { return "desktop-ultra-compose-" + name + ".service" }
