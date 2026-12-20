// Package spawn starts the per-session worker processes.
package spawn

import (
	"net/http"
	"sync"

	"desktop-ultra/internal/sysuser"
	"desktop-ultra/internal/worker"
)

// ExtraEnv is added to every worker's environment (the settings file and
// the daemon's systemd unit, for the Settings app).
var ExtraEnv []string

// Worker is a running session backend. Requests served through it run with
// the session user's permissions.
type Worker interface {
	http.Handler
	// Done is closed when the worker has exited.
	Done() <-chan struct{}
	Stop()
}

// InProcess runs the worker API inside the daemon, as the daemon's own
// user. Only for -dev mode.
func InProcess(u *sysuser.Info) Worker {
	return &inProcess{Handler: worker.NewHandler(worker.Env{
		User: u.Name, Home: u.Home, Shell: u.Shell,
	}), done: make(chan struct{})}
}

type inProcess struct {
	http.Handler
	done chan struct{}
	once sync.Once
}

func (w *inProcess) Done() <-chan struct{} { return w.done }
func (w *inProcess) Stop()                 { w.once.Do(func() { close(w.done) }) }
