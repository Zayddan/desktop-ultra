package sysmgr

import (
	"bufio"
	"cmp"
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

type Firewall struct {
	Tool   string `json:"tool"` // ufw, firewalld, nftables or ""
	Active bool   `json:"active"`
	Rules  string `json:"rules"` // the tool's own listing
	// rules Desktop Ultra can change (ufw and firewalld)
	Managed bool     `json:"managed"`
	List    []FwRule `json:"list"`
	// how you reach the server: never closed from here
	Protected []int `json:"protected"`
	// SSH's ports, when SSH isn't how you reach it: can be closed, with a warning
	SSH []int `json:"ssh"`
}

type FwRule struct {
	// what removing it takes: the ufw rule, or "port:80/tcp", "service:ssh"
	ID      string `json:"id"`
	Action  string `json:"action"` // allow, deny, reject, limit
	Port    string `json:"port"`   // "22", "8000:8100", "" for every port
	Proto   string `json:"proto"`  // tcp, udp, "" for both
	From    string `json:"from"`   // "" for anywhere
	Service string `json:"service,omitempty"`
	Out     bool   `json:"out,omitempty"`
	// removing it would close a protected port
	Keeps bool `json:"keeps,omitempty"`
	// removing it would close SSH
	SSH   bool `json:"ssh,omitempty"`
	ports []portRange
}

type portRange struct {
	lo, hi int
	proto  string
}

func (r FwRule) covers(port int) bool {
	if r.Out || r.Action != "allow" && r.Action != "limit" {
		return false
	}
	if r.Port == "" && r.Service == "" {
		return true
	}
	for _, p := range r.ports {
		if p.lo <= port && port <= p.hi && p.proto != "udp" {
			return true
		}
	}
	return false
}

// setPorts gives a service's rule the ports the service stands for.
func (r *FwRule) setPorts(ports []portRange) {
	r.ports = ports
	r.Port, r.Proto = "", ""
	var names []string
	for i, p := range ports {
		name := strconv.Itoa(p.lo)
		if p.hi != p.lo {
			name += ":" + strconv.Itoa(p.hi)
		}
		if !slices.Contains(names, name) {
			names = append(names, name)
		}
		if i == 0 {
			r.Proto = p.proto
		} else if r.Proto != p.proto {
			r.Proto = ""
		}
	}
	r.Port = strings.Join(names, ",")
}

func fwOut(ctx context.Context, name string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	b, err := cmd.CombinedOutput()
	return strings.TrimSpace(string(b)), err
}

// KeepPort is a port the firewall must leave open: to everyone, or only
// from a network (Docker's, for a proxy in a container).
type KeepPort struct {
	Port int    `json:"port"`
	From string `json:"from,omitempty"`
	// SSH's ports, whatever they are: the browser comes through a tunnel
	SSH bool `json:"ssh,omitempty"`
}

// FirewallStatus reads the firewall; keep are the ports Desktop Ultra is
// reached on.
func FirewallStatus(ctx context.Context, keep []KeepPort) Firewall {
	protected := portsOf(protectedPorts(keep))
	ssh := slices.DeleteFunc(sshPorts(), func(p int) bool { return slices.Contains(protected, p) })
	if has("ufw") {
		if s, err := fwOut(ctx, "ufw", "status", "verbose"); err == nil {
			fw := Firewall{Tool: "ufw", Active: strings.Contains(s, "Status: active"), Rules: s, Managed: true, Protected: protected, SSH: ssh}
			fw.List = ufwRules(ctx)
			markKeeps(fw.List, protected, ssh)
			return fw
		}
	}
	if has("firewall-cmd") {
		if st, _ := fwOut(ctx, "firewall-cmd", "--state"); st == "running" {
			s, _ := fwOut(ctx, "firewall-cmd", "--list-all")
			fw := Firewall{Tool: "firewalld", Active: true, Rules: s, Managed: true, Protected: protected, SSH: ssh}
			fw.List = firewalldRules(ctx)
			markKeeps(fw.List, protected, ssh)
			return fw
		}
	}
	if has("nft") {
		if s, err := fwOut(ctx, "nft", "list", "ruleset"); err == nil {
			return Firewall{Tool: "nftables", Active: strings.TrimSpace(s) != "", Rules: s, Protected: protected}
		}
	}
	return Firewall{Protected: protected}
}

// markKeeps flags the rules that are the last way in for a protected port,
// or for SSH.
func markKeeps(rules []FwRule, protected, ssh []int) {
	for i := range rules {
		last := func(p int) bool { return rules[i].covers(p) && !coveredWithout(rules, i, p) }
		rules[i].Keeps = slices.ContainsFunc(protected, last)
		rules[i].SSH = slices.ContainsFunc(ssh, last)
	}
}

func coveredWithout(rules []FwRule, skip, port int) bool {
	for j, r := range rules {
		if j != skip && r.covers(port) {
			return true
		}
	}
	return false
}

// "Port 22", "Port=22", and the port a ListenAddress gives itself
var sshPortRE = regexp.MustCompile(`(?im)^\s*(?:Port[\s=]+"?|ListenAddress[\s=]+"?(?:\[[^\]\n]+\]|[^\s:"]+):)(\d+)`)

func portsOf(keep []KeepPort) []int {
	var out []int
	for _, k := range keep {
		out = append(out, k.Port)
	}
	slices.Sort(out)
	return slices.Compact(out)
}

func sshPorts() []int {
	var ports []int
	files, _ := filepath.Glob("/etc/ssh/sshd_config.d/*.conf")
	for _, f := range append([]string{"/etc/ssh/sshd_config"}, files...) {
		b, _ := os.ReadFile(f)
		for _, m := range sshPortRE.FindAllStringSubmatch(string(b), -1) {
			if n, _ := strconv.Atoi(m[1]); n > 0 {
				ports = append(ports, n)
			}
		}
	}
	if len(ports) == 0 {
		ports = []int{22}
	}
	slices.Sort(ports)
	return slices.Compact(ports)
}

func protectedPorts(keep []KeepPort) []KeepPort {
	var ports []KeepPort
	for _, k := range keep {
		if k.SSH {
			for _, p := range sshPorts() {
				ports = append(ports, KeepPort{Port: p})
			}
		}
		if k.Port > 0 && k.Port < 65536 {
			ports = append(ports, k)
		}
	}
	slices.SortFunc(ports, func(a, b KeepPort) int { return cmp.Or(a.Port-b.Port, strings.Compare(a.From, b.From)) })
	return slices.Compact(ports)
}

// ---------- ufw ----------

// ufwRules reads the rules as ufw keeps them ("ufw show added"), which
// works whether ufw is on or off, and gives the exact text to delete.
func ufwRules(ctx context.Context) []FwRule {
	s, err := fwOut(ctx, "ufw", "show", "added")
	if err != nil {
		return nil
	}
	var out []FwRule
	apps := map[string][]portRange{}
	sc := bufio.NewScanner(strings.NewReader(s))
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if !strings.HasPrefix(line, "ufw ") {
			continue
		}
		r := parseUfw(strings.TrimPrefix(line, "ufw "))
		if r.Service != "" {
			if _, ok := apps[r.Service]; !ok {
				apps[r.Service] = ufwAppPorts(ctx, r.Service)
			}
			r.setPorts(apps[r.Service])
		}
		out = append(out, r)
	}
	return out
}

// parseUfw reads one rule as "ufw show added" writes it: "allow 22/tcp",
// "deny from 10.0.0.0/8 to any port 5432 proto tcp", "allow OpenSSH",
// "limit in on eth0 to any port 22 proto tcp"…
func parseUfw(rule string) FwRule {
	r := FwRule{ID: rule}
	f := splitQuoted(rule)
	if len(f) == 0 {
		return r
	}
	r.Action = f[0]
	f = f[1:]
	if len(f) > 0 && (f[0] == "in" || f[0] == "out") {
		r.Out = f[0] == "out"
		f = f[1:]
	}
	keyword := slices.ContainsFunc(f, func(s string) bool {
		return s == "from" || s == "to" || s == "on" || s == "port" || s == "proto" || s == "app"
	})
	if !keyword {
		spec := strings.Join(f, " ")
		if port, proto, ok := splitPortProto(spec); ok {
			r.Port, r.Proto = port, proto
			r.ports = toRanges(port, proto)
		} else {
			r.Service = spec
		}
		return r
	}
	for i := 0; i < len(f)-1; i++ {
		v := f[i+1]
		switch f[i] {
		case "from":
			if v != "any" {
				r.From = v
			}
		case "port":
			r.Port = v
		case "proto":
			r.Proto = v
		case "app":
			r.Service = v
		}
	}
	r.ports = toRanges(r.Port, r.Proto)
	return r
}

var portSpecRE = regexp.MustCompile(`^(\d{1,5}(?:[:-]\d{1,5})?(?:,\d{1,5}(?:[:-]\d{1,5})?)*)(?:/(tcp|udp))?$`)

func splitPortProto(spec string) (port, proto string, ok bool) {
	m := portSpecRE.FindStringSubmatch(spec)
	if m == nil {
		return "", "", false
	}
	return m[1], m[2], true
}

func toRanges(port, proto string) []portRange {
	var out []portRange
	for _, part := range strings.Split(port, ",") {
		lo, hi, ok := strings.Cut(strings.ReplaceAll(part, "-", ":"), ":")
		a, err := strconv.Atoi(lo)
		if err != nil {
			continue
		}
		b := a
		if ok {
			b, _ = strconv.Atoi(hi)
		}
		out = append(out, portRange{a, b, proto})
	}
	return out
}

// ufwAppPorts reads an application profile's ports ("ufw app info OpenSSH").
func ufwAppPorts(ctx context.Context, name string) []portRange {
	s, err := fwOut(ctx, "ufw", "app", "info", name)
	if err != nil {
		return nil
	}
	return parseUfwApp(s)
}

// "Port:" when the profile has a single one, "Ports:" otherwise
var ufwAppPortsRE = regexp.MustCompile(`(?m)^Ports?:`)

func parseUfwApp(info string) []portRange {
	at := ufwAppPortsRE.FindStringIndex(info)
	if at == nil {
		return nil
	}
	var out []portRange
	for _, line := range strings.Split(info[at[1]:], "\n") {
		port, proto, ok := splitPortProto(strings.TrimSpace(line))
		if ok {
			out = append(out, toRanges(port, proto)...)
		}
	}
	return out
}

// splitQuoted splits a rule into words, keeping 'Nginx Full' as one.
func splitQuoted(s string) []string {
	var out []string
	var cur strings.Builder
	quote := rune(0)
	started := false
	for _, r := range s {
		switch {
		case quote != 0 && r == quote:
			quote = 0
		case quote == 0 && (r == '\'' || r == '"'):
			quote, started = r, true
		case quote == 0 && r == ' ':
			if started {
				out = append(out, cur.String())
				cur.Reset()
				started = false
			}
		default:
			cur.WriteRune(r)
			started = true
		}
	}
	if started {
		out = append(out, cur.String())
	}
	return out
}

// ---------- firewalld ----------

func firewalldRules(ctx context.Context) []FwRule {
	var out []FwRule
	if s, err := fwOut(ctx, "firewall-cmd", "--list-services"); err == nil {
		for _, svc := range strings.Fields(s) {
			r := FwRule{ID: "service:" + svc, Action: "allow", Service: svc}
			if info, err := fwOut(ctx, "firewall-cmd", "--info-service="+svc); err == nil {
				for _, line := range strings.Split(info, "\n") {
					if v, ok := strings.CutPrefix(strings.TrimSpace(line), "ports:"); ok {
						for _, p := range strings.Fields(v) {
							if port, proto, ok := splitPortProto(p); ok {
								r.ports = append(r.ports, toRanges(port, proto)...)
							}
						}
					}
				}
			}
			r.setPorts(r.ports)
			out = append(out, r)
		}
	}
	if s, err := fwOut(ctx, "firewall-cmd", "--list-ports"); err == nil {
		for _, p := range strings.Fields(s) {
			port, proto, ok := splitPortProto(p)
			if !ok {
				continue
			}
			out = append(out, FwRule{ID: "port:" + p, Action: "allow", Port: strings.ReplaceAll(port, "-", ":"), Proto: proto, ports: toRanges(port, proto)})
		}
	}
	return out
}

// ---------- changes ----------

type FwChange struct {
	Port   string `json:"port"`
	Proto  string `json:"proto"`
	From   string `json:"from"`
	Action string `json:"action"`
}

var portArgRE = regexp.MustCompile(`^\d{1,5}(:\d{1,5})?$`)

func (c FwChange) check() error {
	if !portArgRE.MatchString(c.Port) {
		return errors.New("a port is a number, or a range like 8000:8100")
	}
	for _, r := range toRanges(c.Port, c.Proto) {
		if r.lo < 1 || r.hi > 65535 || r.lo > r.hi {
			return errors.New("ports go from 1 to 65535")
		}
	}
	if c.Proto != "" && c.Proto != "tcp" && c.Proto != "udp" {
		return errors.New("the protocol is tcp, udp or both")
	}
	if strings.Contains(c.Port, ":") && c.Proto == "" {
		return errors.New("a range of ports needs a protocol: tcp or udp")
	}
	if c.From != "" {
		if _, _, err := net.ParseCIDR(c.From); err != nil && net.ParseIP(c.From) == nil {
			return errors.New("from: an address like 192.168.1.10 or a network like 10.0.0.0/8")
		}
	}
	if c.Action != "allow" && c.Action != "deny" {
		return errors.New("a rule allows or denies")
	}
	return nil
}

// AddFirewallRule opens (or closes) a port, refusing to close one of keep.
func AddFirewallRule(ctx context.Context, c FwChange, keep []KeepPort) error {
	if err := c.check(); err != nil {
		return err
	}
	if c.Action == "deny" {
		for _, p := range portsOf(protectedPorts(keep)) {
			for _, r := range toRanges(c.Port, c.Proto) {
				if r.lo <= p && p <= r.hi && r.proto != "udp" {
					return fmt.Errorf("port %d is how you reach this server: it can't be closed from here", p)
				}
			}
		}
	}
	fw := FirewallStatus(ctx, keep)
	switch fw.Tool {
	case "ufw":
		spec := c.Port
		if c.Proto != "" {
			spec += "/" + c.Proto
		}
		args := []string{c.Action, spec}
		if c.From != "" {
			args = []string{c.Action, "from", c.From, "to", "any", "port", c.Port}
			if c.Proto != "" {
				args = append(args, "proto", c.Proto)
			}
		}
		if err := runTool(ctx, "", "ufw", args...); err != nil || c.Action == "allow" {
			return err
		}
		// ufw stops at the first rule that matches: the denial goes above what
		// allows the port. "prepend" skips a rule it already has, whatever its
		// action, so the line above replaced it and it's taken out here.
		if err := runTool(ctx, "", "ufw", append([]string{"delete"}, args...)...); err != nil {
			return err
		}
		return runTool(ctx, "", "ufw", append([]string{"prepend"}, args...)...)
	case "firewalld":
		if c.Action != "allow" || c.From != "" {
			return errors.New("with firewalld, ports can only be opened to everyone from here")
		}
		protos := []string{c.Proto}
		if c.Proto == "" {
			protos = []string{"tcp", "udp"}
		}
		for _, p := range protos {
			if err := runTool(ctx, "", "firewall-cmd", "--permanent", "--add-port="+strings.ReplaceAll(c.Port, ":", "-")+"/"+p); err != nil {
				return err
			}
		}
		return runTool(ctx, "", "firewall-cmd", "--reload")
	}
	return errors.New("no firewall that Desktop Ultra can change: install ufw")
}

// RemoveFirewallRule deletes a rule listed by FirewallStatus, unless it is
// the last one letting a protected port in.
func RemoveFirewallRule(ctx context.Context, id string, keep []KeepPort) error {
	fw := FirewallStatus(ctx, keep)
	i := slices.IndexFunc(fw.List, func(r FwRule) bool { return r.ID == id })
	if i < 0 {
		return errors.New("this rule is no longer there")
	}
	if fw.List[i].Keeps {
		return errors.New("this rule is how you reach this server: add another for its port before removing it")
	}
	switch fw.Tool {
	case "ufw":
		return runTool(ctx, "", "ufw", append([]string{"delete"}, splitQuoted(id)...)...)
	case "firewalld":
		kind, v, _ := strings.Cut(id, ":")
		if err := runTool(ctx, "", "firewall-cmd", "--permanent", "--remove-"+kind+"="+v); err != nil {
			return err
		}
		return runTool(ctx, "", "firewall-cmd", "--reload")
	}
	return errors.New("no firewall that Desktop Ultra can change")
}

// SetUfw turns ufw on or off. Before turning it on, it lets the protected
// ports and SSH in, so that the server stays reachable.
func SetUfw(ctx context.Context, on bool, keep []KeepPort) error {
	if !has("ufw") {
		return errors.New("ufw isn't installed")
	}
	if !on {
		return runTool(ctx, "", "ufw", "disable")
	}
	rules := ufwRules(ctx)
	for _, k := range protectedPorts(append(slices.Clone(keep), KeepPort{SSH: true})) {
		if coveredWithout(rules, -1, k.Port) {
			continue
		}
		args := []string{"allow", strconv.Itoa(k.Port) + "/tcp"}
		if k.From != "" {
			args = []string{"allow", "from", k.From, "to", "any", "port", strconv.Itoa(k.Port), "proto", "tcp"}
		}
		if err := runTool(ctx, "", "ufw", args...); err != nil {
			return err
		}
	}
	return runTool(ctx, "", "ufw", "--force", "enable")
}
