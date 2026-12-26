package sysmgr

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/user"
	"strconv"
	"strings"
	"time"
)

// canReadSystemJournal: root, or in a group journald grants read access to.
// (journalctl does not reliably say when it hides entries.)
func canReadSystemJournal() bool {
	if os.Geteuid() == 0 {
		return true
	}
	gids, err := os.Getgroups()
	if err != nil {
		return false
	}
	for _, gid := range gids {
		if g, err := user.LookupGroupId(strconv.Itoa(gid)); err == nil {
			switch g.Name {
			case "systemd-journal", "adm", "wheel":
				return true
			}
		}
	}
	return false
}

type JournalQuery struct {
	Unit     string `json:"unit,omitempty"`
	Priority int    `json:"priority"` // 0 (emerg) … 7 (debug); <0 or >7 = all
	Since    string `json:"since,omitempty"`
	Cursor   string `json:"cursor,omitempty"` // only entries after this one (follow mode)
	Lines    int    `json:"lines,omitempty"`
	Grep     string `json:"grep,omitempty"` // case-insensitive substring of MESSAGE
	Boot     bool   `json:"boot,omitempty"` // current boot only
}

type JournalEntry struct {
	Cursor   string `json:"cursor"`
	Time     int64  `json:"time"` // ms since epoch
	Priority int    `json:"priority"`
	Unit     string `json:"unit,omitempty"`
	Ident    string `json:"ident,omitempty"`
	PID      string `json:"pid,omitempty"`
	Message  string `json:"message"`
}

// JournalResult: entries in chronological order. Cursor is the newest
// entry seen (to follow from). Limited is set when journalctl warned that
// the caller cannot see the whole system journal.
type JournalResult struct {
	Entries []JournalEntry `json:"entries"`
	Cursor  string         `json:"cursor"`
	Limited bool           `json:"limited"`
}

var sinceOK = map[string]bool{"today": true, "yesterday": true}

func validSince(s string) bool {
	if s == "" || sinceOK[s] {
		return true
	}
	// "-1h", "-30min", "-2d" …
	if strings.HasPrefix(s, "-") && len(s) < 12 {
		for _, c := range s[1:] {
			if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'z') {
				return false
			}
		}
		return true
	}
	_, err := time.Parse("2006-01-02 15:04:05", s)
	return err == nil
}

func Journal(ctx context.Context, q JournalQuery) (*JournalResult, error) {
	if q.Unit != "" && !ValidUnit(q.Unit) {
		return nil, fmt.Errorf("invalid unit name")
	}
	if !validSince(q.Since) {
		return nil, fmt.Errorf("invalid time")
	}
	if len(q.Cursor) > 512 || strings.ContainsAny(q.Cursor, "\n\x00") {
		return nil, fmt.Errorf("invalid cursor")
	}
	if q.Lines <= 0 || q.Lines > 2000 {
		q.Lines = 300
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()

	// no --quiet: it hides the "not seeing messages from other users" hint we detect
	args := []string{"-o", "json", "--no-pager"}
	follow := q.Cursor != ""
	if follow {
		args = append(args, "--after-cursor="+q.Cursor, "-n", "1000")
	} else {
		// newest first, stopped after q.Lines below: with -n, systemd 239
		// (AlmaLinux 8) gives a single entry when there are fewer than asked
		args = append(args, "-r")
	}
	if q.Unit != "" {
		args = append(args, "-u", q.Unit)
	}
	if q.Priority >= 0 && q.Priority <= 7 {
		args = append(args, "-p", "0.."+strconv.Itoa(q.Priority))
	}
	if q.Since != "" {
		args = append(args, "--since="+q.Since)
	}
	if q.Boot {
		args = append(args, "-b")
	}

	cmd := command(ctx, "journalctl", args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("journalctl: %w", err)
	}

	res := &JournalResult{Entries: []JournalEntry{}}
	grep := strings.ToLower(q.Grep)
	sc := bufio.NewScanner(stdout)
	sc.Buffer(make([]byte, 256*1024), 8<<20)
	scanned := 0
	for sc.Scan() {
		scanned++
		e, ok := decodeEntry(sc.Bytes())
		if !ok {
			continue
		}
		if !follow && res.Cursor == "" {
			res.Cursor = e.Cursor // first line of a reversed read = newest
		}
		if follow {
			res.Cursor = e.Cursor
		}
		if grep != "" && !strings.Contains(strings.ToLower(e.Message), grep) &&
			!strings.Contains(strings.ToLower(e.Ident), grep) {
			continue
		}
		res.Entries = append(res.Entries, e)
		if !follow && len(res.Entries) >= q.Lines || scanned > 300000 {
			break
		}
	}
	_ = cmd.Process.Kill()
	_ = cmd.Wait()
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("journalctl: %w", err)
	}

	msg := stderr.String()
	if !canReadSystemJournal() || strings.Contains(msg, "insufficient permissions") ||
		strings.Contains(msg, "not seeing messages from other users") {
		res.Limited = true
	}
	if len(res.Entries) == 0 && res.Cursor == "" && strings.Contains(msg, "No journal files") {
		res.Limited = true
	}
	if !follow { // back to chronological order
		for i, j := 0, len(res.Entries)-1; i < j; i, j = i+1, j-1 {
			res.Entries[i], res.Entries[j] = res.Entries[j], res.Entries[i]
		}
	}
	if follow && res.Cursor == "" {
		res.Cursor = q.Cursor
	}
	return res, nil
}

func decodeEntry(line []byte) (JournalEntry, bool) {
	var raw map[string]json.RawMessage
	if json.Unmarshal(line, &raw) != nil {
		return JournalEntry{}, false
	}
	e := JournalEntry{Priority: 6}
	e.Cursor = str(raw["__CURSOR"])
	if us, err := strconv.ParseInt(str(raw["__REALTIME_TIMESTAMP"]), 10, 64); err == nil {
		e.Time = us / 1000
	}
	if p, err := strconv.Atoi(str(raw["PRIORITY"])); err == nil {
		e.Priority = p
	}
	e.Unit = str(raw["_SYSTEMD_UNIT"])
	if e.Unit == "" {
		e.Unit = str(raw["UNIT"])
	}
	e.Ident = str(raw["SYSLOG_IDENTIFIER"])
	if e.Ident == "" {
		e.Ident = str(raw["_COMM"])
	}
	e.PID = str(raw["_PID"])
	e.Message = str(raw["MESSAGE"])
	if len(e.Message) > 8000 {
		e.Message = e.Message[:8000] + "…"
	}
	return e, e.Cursor != ""
}

// str decodes a journal JSON field: a string, or an array of bytes for
// non-UTF-8 values (journalctl -o json encodes those as number arrays).
func str(v json.RawMessage) string {
	if len(v) == 0 {
		return ""
	}
	var s string
	if json.Unmarshal(v, &s) == nil {
		return s
	}
	var b []byte
	var nums []int
	if json.Unmarshal(v, &nums) == nil {
		b = make([]byte, len(nums))
		for i, n := range nums {
			b[i] = byte(n)
		}
		return strings.ToValidUTF8(string(b), "�")
	}
	var many []json.RawMessage // a field present several times: keep the first
	if json.Unmarshal(v, &many) == nil && len(many) > 0 {
		return str(many[0])
	}
	return ""
}
