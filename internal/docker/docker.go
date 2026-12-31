// Package docker talks to the Docker Engine API over its Unix socket.
//
// Access to that socket is root-equivalent. The worker uses it directly when
// the account may (the docker group); otherwise every request goes through
// the administrative helper, which only lets through the requests listed in
// Allowed.
package docker

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
)

// Socket is the Docker daemon's socket: $DOCKER_HOST when it names one, else
// the default.
func Socket() string {
	if h, ok := strings.CutPrefix(os.Getenv("DOCKER_HOST"), "unix://"); ok && h != "" {
		return h
	}
	return "/var/run/docker.sock"
}

// Installed reports whether a Docker daemon's socket is there.
func Installed() bool {
	st, err := os.Stat(Socket())
	return err == nil && st.Mode()&os.ModeSocket != 0
}

// Present reports whether Docker is installed, running or not: its socket, its
// daemon's program or its systemd unit.
func Present() bool {
	if Installed() {
		return true
	}
	for _, p := range []string{
		"/usr/bin/dockerd", "/usr/sbin/dockerd", "/usr/local/bin/dockerd",
		"/lib/systemd/system/docker.service", "/usr/lib/systemd/system/docker.service", "/etc/systemd/system/docker.service",
	} {
		if _, err := os.Stat(p); err == nil {
			return true
		}
	}
	return false
}

func Reachable(ctx context.Context) bool {
	res, err := Do(ctx, Request{Method: "GET", Path: "/_ping"})
	return err == nil && res.Status == http.StatusOK
}

var client = &http.Client{
	Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", Socket())
		},
		MaxIdleConns:    4,
		IdleConnTimeout: 30 * time.Second,
	},
}

// Request is one call to the Engine API: an unversioned path (the daemon's
// current API version), its query, a JSON body.
type Request struct {
	Method string          `json:"method"`
	Path   string          `json:"path"`
	Query  url.Values      `json:"query,omitempty"`
	Body   json.RawMessage `json:"body,omitempty"`
}

type Response struct {
	Status int    `json:"status"`
	Body   []byte `json:"body"`
}

// maxBody: what is read of an answer (logs are asked with a limit).
const maxBody = 24 << 20

func Do(ctx context.Context, req Request) (*Response, error) {
	u := "http://docker" + req.Path
	if len(req.Query) > 0 {
		u += "?" + req.Query.Encode()
	}
	var body io.Reader
	if len(req.Body) > 0 {
		body = bytes.NewReader(req.Body)
	}
	hr, err := http.NewRequestWithContext(ctx, req.Method, u, body)
	if err != nil {
		return nil, err
	}
	if body != nil {
		hr.Header.Set("Content-Type", "application/json")
	}
	res, err := client.Do(hr)
	if err != nil {
		var ne *net.OpError
		if errors.As(err, &ne) && errors.Is(ne.Err, os.ErrPermission) {
			return nil, ErrPermission
		}
		if errors.As(err, &ne) {
			return nil, ErrNotRunning
		}
		return nil, err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, maxBody))
	if err != nil {
		return nil, err
	}
	return &Response{Status: res.StatusCode, Body: b}, nil
}

var (
	ErrPermission = errors.New("this account may not use Docker")
	ErrNotRunning = errors.New("the Docker daemon isn't running")
)

// Err turns an error answer into an error ({"message": "..."} from the daemon).
func (r *Response) Err() error {
	if r.Status < 300 {
		return nil
	}
	var m struct{ Message string }
	if json.Unmarshal(r.Body, &m) == nil && m.Message != "" {
		return &APIError{r.Status, m.Message}
	}
	return &APIError{r.Status, fmt.Sprintf("Docker answered %d", r.Status)}
}

type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string { return e.Message }

// what may go through the administrative helper as a raw request: reading,
// and the actions the app offers. Never exec, nor create: a new container
// goes through Run, which builds the request itself.
var (
	idPart    = `[A-Za-z0-9][A-Za-z0-9_.-]{0,127}`
	imagePart = `[A-Za-z0-9][A-Za-z0-9_.:/@%-]{0,255}` // a name, escaped once in the path
	allowed   = []struct {
		method string
		re     *regexp.Regexp
	}{
		{"GET", regexp.MustCompile(`^/(_ping|version|info|containers/json|images/json|volumes|networks|system/df)$`)},
		{"GET", regexp.MustCompile(`^/containers/` + idPart + `/(json|stats|logs)$`)},
		{"GET", regexp.MustCompile(`^/images/` + imagePart + `/json$`)},
		{"GET", regexp.MustCompile(`^/distribution/` + imagePart + `/json$`)},
		{"POST", regexp.MustCompile(`^/containers/` + idPart + `/(start|stop|restart|kill|pause|unpause)$`)},
		{"DELETE", regexp.MustCompile(`^/containers/` + idPart + `$`)},
		{"POST", regexp.MustCompile(`^/images/create$`)},
		{"DELETE", regexp.MustCompile(`^/images/` + imagePart + `$`)},
		{"POST", regexp.MustCompile(`^/(images|volumes|containers)/prune$`)},
		{"DELETE", regexp.MustCompile(`^/(volumes|networks)/` + idPart + `$`)},
	}
	allowedQuery = map[string]bool{
		"all": true, "size": true, "stream": true, "one-shot": true, "stdout": true, "stderr": true,
		"timestamps": true, "tail": true, "since": true, "t": true, "force": true, "v": true,
		"fromImage": true, "tag": true, "filters": true, "noprune": true, "type": true,
	}
)

func Allowed(req Request) error {
	if strings.Contains(req.Path, "..") {
		return errors.New("request not allowed")
	}
	ok := false
	for _, a := range allowed {
		if a.method == req.Method && a.re.MatchString(req.Path) {
			ok = true
			break
		}
	}
	if !ok {
		return fmt.Errorf("request not allowed: %s %s", req.Method, req.Path)
	}
	for k := range req.Query {
		if !allowedQuery[k] {
			return fmt.Errorf("parameter not allowed: %s", k)
		}
	}
	if len(req.Body) > 0 {
		return errors.New("request not allowed: no body")
	}
	return nil
}
