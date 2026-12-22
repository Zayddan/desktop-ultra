// Package audit keeps the trail of who signed in to Desktop Ultra and what
// was done with administrative access. The daemon and the sudo helpers
// append to the same file, one JSON object per line.
//
// It is a record, not a safeguard: an administrator can edit it like any
// root file. sudo's own log and the journal stay the reference.
package audit

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"
)

// Kinds of entries.
const (
	SignIn       = "signin"
	SignInFailed = "signin-failed"
	Unlock       = "unlock"
	Action       = "action"
)

type Entry struct {
	Time   int64  `json:"time"` // ms
	Kind   string `json:"kind"`
	User   string `json:"user,omitempty"`
	Action string `json:"action,omitempty"`
	// Code and Args say Action again for the interface to put in its own words
	Code string         `json:"code,omitempty"`
	Args map[string]any `json:"args,omitempty"`
	// how someone signed in: password, passkey, sign-in link
	Method string `json:"method,omitempty"`
	From   string `json:"from,omitempty"`
	Error  string `json:"error,omitempty"`
}

const maxSize = 1 << 20

var mu sync.Mutex

func Path(dataDir string) string { return filepath.Join(dataDir, "audit.log") }

// Record appends e. Failing to write is logged by the caller's log, never
// fatal: the action itself already happened.
func Record(dataDir string, e Entry) error {
	if dataDir == "" {
		return nil
	}
	if e.Time == 0 {
		e.Time = time.Now().UnixMilli()
	}
	b, err := json.Marshal(e)
	if err != nil {
		return err
	}
	mu.Lock()
	defer mu.Unlock()
	p := Path(dataDir)
	if st, err := os.Stat(p); err == nil && st.Size() > maxSize {
		os.Rename(p, p+".1")
	}
	f, err := os.OpenFile(p, os.O_WRONLY|os.O_APPEND|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	// one write per line, so processes appending at once don't interleave
	_, err = f.Write(append(b, '\n'))
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	return err
}

// Read returns the newest entries first, at most limit, of the kinds given
// (all when none).
func Read(dataDir string, limit int, kinds ...string) ([]Entry, error) {
	var all []Entry
	for _, p := range []string{Path(dataDir) + ".1", Path(dataDir)} {
		f, err := os.Open(p)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 64*1024), 64*1024)
		for sc.Scan() {
			var e Entry
			if json.Unmarshal(sc.Bytes(), &e) != nil {
				continue
			}
			if len(kinds) == 0 || slices.Contains(kinds, e.Kind) {
				all = append(all, e)
			}
		}
		f.Close()
	}
	slices.Reverse(all)
	if limit > 0 && len(all) > limit {
		all = all[:limit]
	}
	if all == nil {
		all = []Entry{}
	}
	return all, nil
}
