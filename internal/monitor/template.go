package monitor

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"
)

// A template is the JSON body to send, written by the user, with
// placeholders. Text ones are inserted escaped, to go between quotes
// ("{{title}}"); the others are JSON values of their own ({{alerts}}).
var placeholderRe = regexp.MustCompile(`\{\{\s*([a-z]+)\s*\}\}`)

var textPlaceholders = map[string]func(Message) string{
	"title":    func(m Message) string { return m.Title },
	"text":     func(m Message) string { return m.Text },
	"host":     func(m Message) string { return m.Host },
	"url":      func(m Message) string { return m.Link },
	"severity": severity,
	"status":   status,
	"time":     func(m Message) string { return time.Unix(m.Time, 0).UTC().Format(time.RFC3339) },
}

var valuePlaceholders = map[string]func(Message) string{
	"timestamp": func(m Message) string { return fmt.Sprint(m.Time) },
	"critical":  func(m Message) string { return fmt.Sprint(m.Critical) },
	"resolved":  func(m Message) string { return fmt.Sprint(m.Resolved) },
	"alerts": func(m Message) string {
		a := m.Alerts
		if a == nil {
			a = []Alert{}
		}
		b, _ := json.Marshal(a)
		return string(b)
	},
}

func severity(m Message) string {
	switch {
	case m.Resolved:
		return "resolved"
	case m.Critical:
		return "critical"
	case m.Test:
		return "info"
	}
	return "warning"
}

func status(m Message) string {
	switch {
	case m.Test:
		return "test"
	case m.Resolved:
		return "resolved"
	}
	return "firing"
}

func render(tpl string, m Message) ([]byte, error) {
	for _, loc := range placeholderRe.FindAllStringSubmatchIndex(tpl, -1) {
		name := tpl[loc[2]:loc[3]]
		if _, ok := textPlaceholders[name]; ok && !inString(tpl[:loc[0]]) {
			return nil, fmt.Errorf("put %s between quotes: it is text", tpl[loc[0]:loc[1]])
		}
	}
	var bad []string
	out := placeholderRe.ReplaceAllStringFunc(tpl, func(s string) string {
		name := placeholderRe.FindStringSubmatch(s)[1]
		if f, ok := textPlaceholders[name]; ok {
			b, _ := json.Marshal(f(m))
			return string(b[1 : len(b)-1])
		}
		if f, ok := valuePlaceholders[name]; ok {
			return f(m)
		}
		bad = append(bad, s)
		return s
	})
	if len(bad) > 0 {
		return nil, fmt.Errorf("unknown placeholder %s", bad[0])
	}
	if !json.Valid([]byte(out)) {
		var x any
		err := json.Unmarshal([]byte(out), &x)
		var se *json.SyntaxError
		if errors.As(err, &se) {
			line := 1 + strings.Count(out[:min(int(se.Offset), len(out))], "\n")
			return nil, fmt.Errorf("the message isn't valid JSON (line %d): %v", line, err)
		}
		return nil, fmt.Errorf("the message isn't valid JSON: %v", err)
	}
	return []byte(out), nil
}

// inString tells whether a JSON text ending with before is inside a string.
func inString(before string) bool {
	in, esc := false, false
	for i := 0; i < len(before); i++ {
		switch c := before[i]; {
		case esc:
			esc = false
		case in && c == '\\':
			esc = true
		case c == '"':
			in = !in
		}
	}
	return in
}

var headerNameRe = regexp.MustCompile(`^[A-Za-z0-9-]{1,64}$`)

// headers reads one "Name: value" per line.
func parseHeaders(s string) (http.Header, error) {
	h := http.Header{}
	for i, l := range strings.Split(s, "\n") {
		l = strings.TrimSpace(l)
		if l == "" {
			continue
		}
		name, value, ok := strings.Cut(l, ":")
		name, value = strings.TrimSpace(name), strings.TrimSpace(value)
		if !ok || !headerNameRe.MatchString(name) {
			return nil, fmt.Errorf("header line %d: write Name: value", i+1)
		}
		switch strings.ToLower(name) {
		case "host", "content-length", "transfer-encoding", "connection":
			return nil, fmt.Errorf("header %s can't be set", name)
		}
		h.Add(name, value)
	}
	return h, nil
}
