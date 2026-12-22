// Package sandbox runs an app's program kept to its own folders and with no
// way to reach other programs: Landlock for files, seccomp for sockets.
//
// The worker starts `desktop-ultra sandbox [--ro dir]... [--rw dir]... --
// command...`, which locks itself in, then execs the command: the limits
// hold for it and everything it starts.
package sandbox

// Support says what this server can enforce.
type Support struct {
	// Files: the program only reaches the folders it was given.
	Files bool `json:"files"`
	// Connect: the program can't connect to anything, Docker's socket and
	// the user's session bus included, nor open network sockets.
	Connect bool `json:"connect"`
}

// Spec is what the program may use.
type Spec struct {
	ReadOnly  []string // read and run
	ReadWrite []string
	// Network: it may open network connections, but no Unix socket at all
	// (that is how it would reach Docker or the session bus), so it listens
	// on a socket opened for it.
	Network bool
}

// Args are the arguments for the sandbox subcommand.
func (s Spec) Args(command []string) []string {
	args := []string{"sandbox"}
	if s.Network {
		args = append(args, "--net")
	}
	for _, d := range s.ReadOnly {
		args = append(args, "--ro", d)
	}
	for _, d := range s.ReadWrite {
		args = append(args, "--rw", d)
	}
	return append(append(args, "--"), command...)
}

// parse reads the sandbox subcommand's arguments.
func parse(args []string) (Spec, []string, bool) {
	var s Spec
	for len(args) > 0 {
		switch args[0] {
		case "--":
			if len(args) < 2 {
				return s, nil, false
			}
			return s, args[1:], true
		case "--net":
			s.Network = true
			args = args[1:]
		case "--ro", "--rw":
			if len(args) < 2 || args[1] == "" || args[1][0] != '/' {
				return s, nil, false
			}
			if args[0] == "--ro" {
				s.ReadOnly = append(s.ReadOnly, args[1])
			} else {
				s.ReadWrite = append(s.ReadWrite, args[1])
			}
			args = args[2:]
		default:
			return s, nil, false
		}
	}
	return s, nil, false
}

// System folders every program needs to start: read and run only.
var systemDirs = []string{"/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32", "/etc", "/opt", "/snap", "/nix", "/proc", "/sys", "/dev"}
