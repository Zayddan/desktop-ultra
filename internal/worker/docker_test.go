package worker

import (
	"encoding/binary"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"desktop-ultra/internal/docker"
)

func frame(stream byte, s string) []byte {
	h := []byte{stream, 0, 0, 0, 0, 0, 0, 0}
	binary.BigEndian.PutUint32(h[4:], uint32(len(s)))
	return append(h, s...)
}

func TestParseLogs(t *testing.T) {
	var b []byte
	b = append(b, frame(1, "2026-12-19T13:00:00.100000000Z processed order 1\n")...)
	b = append(b, frame(2, "2026-12-19T13:00:00.200000000Z warning: slow\n")...)
	b = append(b, frame(1, "2026-12-19T13:00:01.5Z processed order 2\r\n2026-12-19T13:00:02Z processed order 3\n")...)
	lines, cursor := parseLogs(b, time.Time{})
	if len(lines) != 4 || !lines[1].Err || lines[2].Text != "processed order 2" || cursor != "2026-12-19T13:00:02Z" {
		t.Fatalf("%+v %q", lines, cursor)
	}
	after, _ := time.Parse(time.RFC3339Nano, "2026-12-19T13:00:01.5Z")
	if lines, _ := parseLogs(b, after); len(lines) != 1 || lines[0].Text != "processed order 3" {
		t.Fatalf("after: %+v", lines)
	}
	// a container with a TTY: plain text
	lines, _ = parseLogs([]byte("2026-12-19T13:00:00Z hello\n2026-12-19T13:00:01Z world\n"), time.Time{})
	if len(lines) != 2 || lines[1].Text != "world" || lines[1].Err {
		t.Fatalf("tty: %+v", lines)
	}
}

func TestPullQuery(t *testing.T) {
	for ref, want := range map[string]url.Values{
		"nginx":                  {"fromImage": {"nginx"}, "tag": {"latest"}},
		"nginx:alpine":           {"fromImage": {"nginx"}, "tag": {"alpine"}},
		"ghcr.io/owner/app:v2":   {"fromImage": {"ghcr.io/owner/app"}, "tag": {"v2"}},
		"localhost:5000/app":     {"fromImage": {"localhost:5000/app"}, "tag": {"latest"}},
		"localhost:5000/app:1.0": {"fromImage": {"localhost:5000/app"}, "tag": {"1.0"}},
	} {
		if got := docker.PullQuery(ref); got.Encode() != want.Encode() {
			t.Errorf("%s: %v, want %v", ref, got, want)
		}
		if !validImageRef(ref) {
			t.Errorf("%s refused", ref)
		}
	}
	for _, bad := range []string{"-x", "Nginx", "a b", "nginx;rm", "../x", ""} {
		if validImageRef(bad) {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestDockerAllowed(t *testing.T) {
	ok := []docker.Request{
		{Method: "GET", Path: "/containers/json", Query: url.Values{"all": {"1"}}},
		{Method: "POST", Path: "/containers/demo-shop-web-1/restart", Query: url.Values{"t": {"10"}}},
		{Method: "DELETE", Path: "/images/sha256:" + string(make([]byte, 0)) + "abc"},
		{Method: "DELETE", Path: "/networks/0a1b2c"},
		{Method: "POST", Path: "/images/create", Query: url.Values{"fromImage": {"nginx"}, "tag": {"alpine"}}},
	}
	for _, r := range ok {
		if err := docker.Allowed(r); err != nil {
			t.Errorf("%s %s: %v", r.Method, r.Path, err)
		}
	}
	bad := []docker.Request{
		{Method: "POST", Path: "/containers/create"},
		{Method: "POST", Path: "/containers/x/exec"},
		{Method: "POST", Path: "/containers/x/start", Body: []byte(`{}`)},
		{Method: "GET", Path: "/containers/../../etc/json"},
		{Method: "POST", Path: "/build"},
		{Method: "POST", Path: "/networks/create"},
		{Method: "POST", Path: "/networks/x/connect"},
		{Method: "GET", Path: "/containers/json", Query: url.Values{"evil": {"1"}}},
		{Method: http.MethodPut, Path: "/containers/x/archive"},
	}
	for _, r := range bad {
		if docker.Allowed(r) == nil {
			t.Errorf("%s %s allowed", r.Method, r.Path)
		}
	}
}

func TestParseStats(t *testing.T) {
	s, ok := parseStats([]byte(`{"cpu_stats":{"cpu_usage":{"total_usage":2000000000},"system_cpu_usage":20000000000,"online_cpus":4},
	"precpu_stats":{"cpu_usage":{"total_usage":1000000000},"system_cpu_usage":10000000000},
	"memory_stats":{"usage":10485760,"limit":2147483648,"stats":{"inactive_file":2097152}},
	"networks":{"eth0":{"rx_bytes":100,"tx_bytes":50},"eth1":{"rx_bytes":1,"tx_bytes":2}}}`))
	if !ok || s.CPU != 10 || s.Mem != 8388608 || s.MemLimit != 2147483648 || s.Rx != 101 || s.Tx != 52 {
		t.Fatalf("%+v", s)
	}
}

func TestComposeJobLines(t *testing.T) {
	j := &composeJob{}
	j.Write([]byte(" Container a  Starting\r\n Contai"))
	j.Write([]byte("ner a  Started\n\n"))
	j.Write([]byte("tail"))
	j.Write([]byte("\n"))
	if got := strings.Join(j.all, "|"); got != " Container a  Starting| Container a  Started|tail" {
		t.Errorf("lines: %q", got)
	}
	if unitAction("Desktop Ultra: compose up demo-shop") != "up" || unitAction("other") != "" {
		t.Error("unitAction")
	}
}
