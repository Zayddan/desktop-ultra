package sysmgr

import (
	"context"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"net"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
)

// Network: interfaces and their traffic, default routes, DNS, listening
// ports, firewall status. Read from /sys and /proc (no iproute2 needed).

type Iface struct {
	Name    string   `json:"name"`
	Kind    string   `json:"kind"` // ethernet, wireless, loopback, bridge, virtual
	State   string   `json:"state"`
	MAC     string   `json:"mac,omitempty"`
	MTU     int      `json:"mtu"`
	Speed   int      `json:"speed,omitempty"` // Mbit/s
	Addrs   []string `json:"addrs"`
	RxBytes uint64   `json:"rxBytes"`
	TxBytes uint64   `json:"txBytes"`
}

type Route struct {
	Iface   string `json:"iface"`
	Gateway string `json:"gateway"`
	Family  string `json:"family"`
}

type NetInfo struct {
	Hostname   string   `json:"hostname"`
	Interfaces []Iface  `json:"interfaces"`
	Gateways   []Route  `json:"gateways"`
	DNS        []string `json:"dns"`
	Search     []string `json:"search,omitempty"`
	Resolver   string   `json:"resolver,omitempty"` // "systemd-resolved" when it proxies DNS
}

func readTrim(p string) string {
	b, _ := os.ReadFile(p)
	return strings.TrimSpace(string(b))
}

func readUint(p string) uint64 {
	n, _ := strconv.ParseUint(readTrim(p), 10, 64)
	return n
}

func ifaceKind(name string, loopback bool) string {
	base := "/sys/class/net/" + name
	switch {
	case loopback:
		return "loopback"
	case exists(base + "/wireless"):
		return "wireless"
	case exists(base + "/bridge"):
		return "bridge"
	case !exists(base + "/device"):
		return "virtual" // veth, docker0, tun, wireguard…
	}
	return "ethernet"
}

func exists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

func Network() (NetInfo, error) {
	var info NetInfo
	info.Hostname, _ = os.Hostname()
	ifs, err := net.Interfaces()
	if err != nil {
		return info, err
	}
	for _, i := range ifs {
		base := "/sys/class/net/" + i.Name
		it := Iface{
			Name: i.Name, MTU: i.MTU, MAC: i.HardwareAddr.String(),
			Kind:    ifaceKind(i.Name, i.Flags&net.FlagLoopback != 0),
			State:   readTrim(base + "/operstate"),
			RxBytes: readUint(base + "/statistics/rx_bytes"),
			TxBytes: readUint(base + "/statistics/tx_bytes"),
			Addrs:   []string{},
		}
		if s, err := strconv.Atoi(readTrim(base + "/speed")); err == nil && s > 0 {
			it.Speed = s
		}
		if it.State == "unknown" && i.Flags&net.FlagUp != 0 {
			it.State = "up" // loopback, tun…
		}
		if addrs, err := i.Addrs(); err == nil {
			for _, a := range addrs {
				it.Addrs = append(it.Addrs, a.String())
			}
		}
		info.Interfaces = append(info.Interfaces, it)
	}
	info.Gateways = gateways()
	info.DNS, info.Search, info.Resolver = dns()
	return info, nil
}

func gateways() []Route {
	var out []Route
	b, _ := os.ReadFile("/proc/net/route")
	for _, l := range strings.Split(string(b), "\n")[1:] {
		f := strings.Fields(l)
		if len(f) < 3 || f[1] != "00000000" {
			continue
		}
		g, err := hex.DecodeString(f[2])
		if err != nil || len(g) != 4 {
			continue
		}
		ip := net.IPv4(g[3], g[2], g[1], g[0]) // little endian
		out = append(out, Route{Iface: f[0], Gateway: ip.String(), Family: "IPv4"})
	}
	b, _ = os.ReadFile("/proc/net/ipv6_route")
	for _, l := range strings.Split(string(b), "\n") {
		f := strings.Fields(l)
		if len(f) < 10 || f[0] != strings.Repeat("0", 32) || f[1] != "00" || f[4] == strings.Repeat("0", 32) {
			continue
		}
		g, err := hex.DecodeString(f[4])
		if err != nil || len(g) != 16 {
			continue
		}
		out = append(out, Route{Iface: f[9], Gateway: net.IP(g).String(), Family: "IPv6"})
	}
	return out
}

func parseResolv(p string) (ns, search []string) {
	b, _ := os.ReadFile(p)
	for _, l := range strings.Split(string(b), "\n") {
		f := strings.Fields(l)
		if len(f) < 2 {
			continue
		}
		switch f[0] {
		case "nameserver":
			ns = append(ns, f[1])
		case "search", "domain":
			search = append(search, f[1:]...)
		}
	}
	return
}

func dns() (ns, search []string, resolver string) {
	ns, search = parseResolv("/etc/resolv.conf")
	if len(ns) == 1 && ns[0] == "127.0.0.53" {
		// systemd-resolved: show the real upstream servers
		if up, s := parseResolv("/run/systemd/resolve/resolv.conf"); len(up) > 0 {
			return up, s, "systemd-resolved"
		}
		resolver = "systemd-resolved"
	}
	if ns == nil {
		ns = []string{}
	}
	return
}

type Port struct {
	Proto   string `json:"proto"` // tcp, udp
	Addr    string `json:"addr"`
	Port    int    `json:"port"`
	PID     int    `json:"pid,omitempty"`
	Process string `json:"process,omitempty"`
	User    string `json:"user,omitempty"`
}

// ListeningPorts lists TCP listeners and bound UDP sockets. The owning
// process is found for the caller's own processes (all of them as root).
func ListeningPorts() []Port {
	owners := socketOwners()
	names := map[int]string{}
	var out []Port
	seen := map[string]bool{}
	for _, src := range []struct{ file, proto string }{
		{"/proc/net/tcp", "tcp"}, {"/proc/net/tcp6", "tcp"}, {"/proc/net/udp", "udp"}, {"/proc/net/udp6", "udp"},
	} {
		b, err := os.ReadFile(src.file)
		if err != nil {
			continue
		}
		for _, l := range strings.Split(string(b), "\n")[1:] {
			f := strings.Fields(l)
			if len(f) < 10 {
				continue
			}
			// TCP: only LISTEN (0A); UDP: unconnected (07) sockets
			if (src.proto == "tcp" && f[3] != "0A") || (src.proto == "udp" && f[3] != "07") {
				continue
			}
			addr, port, ok := parseHexAddr(f[1])
			if !ok {
				continue
			}
			p := Port{Proto: src.proto, Addr: addr, Port: port}
			if uid, err := strconv.Atoi(f[7]); err == nil {
				p.User = userName(uid)
			}
			if pid := owners[f[9]]; pid > 0 {
				p.PID = pid
				if _, ok := names[pid]; !ok {
					names[pid] = readTrim("/proc/" + strconv.Itoa(pid) + "/comm")
				}
				p.Process = names[pid]
			}
			key := p.Proto + p.Addr + strconv.Itoa(p.Port)
			if seen[key] {
				continue
			}
			seen[key] = true
			out = append(out, p)
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Port != out[j].Port {
			return out[i].Port < out[j].Port
		}
		return out[i].Proto < out[j].Proto
	})
	return out
}

func parseHexAddr(s string) (string, int, bool) {
	host, port, ok := strings.Cut(s, ":")
	if !ok {
		return "", 0, false
	}
	pn, err := strconv.ParseUint(port, 16, 16)
	if err != nil {
		return "", 0, false
	}
	raw, err := hex.DecodeString(host)
	if err != nil {
		return "", 0, false
	}
	var ip net.IP
	switch len(raw) {
	case 4:
		ip = net.IPv4(raw[3], raw[2], raw[1], raw[0])
	case 16: // four little-endian 32-bit words
		ip = make(net.IP, 16)
		for w := 0; w < 4; w++ {
			binary.BigEndian.PutUint32(ip[w*4:], binary.LittleEndian.Uint32(raw[w*4:]))
		}
		if v4 := ip.To4(); v4 != nil && !ip.IsUnspecified() {
			ip = v4 // IPv4-mapped
		}
	default:
		return "", 0, false
	}
	a := ip.String()
	if ip.IsUnspecified() {
		if len(raw) == 4 {
			a = "0.0.0.0"
		} else {
			a = "::"
		}
	}
	return a, int(pn), true
}

var userNames sync.Map

func userName(uid int) string {
	if v, ok := userNames.Load(uid); ok {
		return v.(string)
	}
	name := strconv.Itoa(uid)
	if u, err := user.LookupId(name); err == nil {
		name = u.Username
	}
	userNames.Store(uid, name)
	return name
}

// socketOwners maps socket inode -> pid for the processes we can inspect.
func socketOwners() map[string]int {
	out := map[string]int{}
	pids, _ := filepath.Glob("/proc/[0-9]*")
	for _, p := range pids {
		pid, err := strconv.Atoi(filepath.Base(p))
		if err != nil {
			continue
		}
		fds, err := os.ReadDir(p + "/fd")
		if err != nil {
			continue
		}
		for _, fd := range fds {
			link, err := os.Readlink(p + "/fd/" + fd.Name())
			if err == nil && strings.HasPrefix(link, "socket:[") {
				out[strings.TrimSuffix(strings.TrimPrefix(link, "socket:["), "]")] = pid
			}
		}
	}
	return out
}

type Firewall struct {
	Tool   string `json:"tool"`   // ufw, firewalld, nftables or ""
	Active bool   `json:"active"` //
	Rules  string `json:"rules"`  // the tool's own listing
}

func FirewallStatus(ctx context.Context) Firewall {
	out := func(name string, args ...string) (string, error) {
		cmd := exec.CommandContext(ctx, name, args...)
		cmd.Env = append(os.Environ(), "LC_ALL=C")
		b, err := cmd.CombinedOutput()
		return strings.TrimSpace(string(b)), err
	}
	if _, err := exec.LookPath("ufw"); err == nil {
		s, err := out("ufw", "status", "verbose")
		if err == nil {
			return Firewall{Tool: "ufw", Active: strings.Contains(s, "Status: active"), Rules: s}
		}
	}
	if _, err := exec.LookPath("firewall-cmd"); err == nil {
		if st, _ := out("firewall-cmd", "--state"); st == "running" {
			s, _ := out("firewall-cmd", "--list-all")
			return Firewall{Tool: "firewalld", Active: true, Rules: s}
		}
	}
	if _, err := exec.LookPath("nft"); err == nil {
		if s, err := out("nft", "list", "ruleset"); err == nil {
			return Firewall{Tool: "nftables", Active: strings.TrimSpace(s) != "", Rules: s}
		}
	}
	return Firewall{}
}

var hostnameRE = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`)

func SetHostname(ctx context.Context, name string) error {
	if !hostnameRE.MatchString(name) {
		return errors.New("a host name uses letters, digits and -, up to 63 characters")
	}
	if _, err := exec.LookPath("hostnamectl"); err == nil && systemdRunning() {
		return runTool(ctx, "", "hostnamectl", "set-hostname", name)
	}
	if err := os.WriteFile("/etc/hostname", []byte(name+"\n"), 0o644); err != nil {
		return err
	}
	return runTool(ctx, "", "hostname", name)
}
