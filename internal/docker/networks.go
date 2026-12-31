package docker

import (
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/netip"
)

// NetworkSpec is a bridge network to create: the request is built here, never
// taken as is from the page.
type NetworkSpec struct {
	Name     string `json:"name"`
	Subnet   string `json:"subnet,omitempty"`  // "172.30.0.0/24"; Docker picks one when empty
	Gateway  string `json:"gateway,omitempty"` // needs a subnet
	Internal bool   `json:"internal,omitempty"`
}

// NetworkLink connects a container to a network, or disconnects it.
type NetworkLink struct {
	Network   string `json:"network"`
	Container string `json:"container"`
	Connect   bool   `json:"connect"`
}

// NetworkError is a mistake in the spec, with a code for the page.
type NetworkError struct{ Code, Message, Iface string }

func (e *NetworkError) Error() string { return e.Message }

// BuiltinNetwork: Docker makes these itself and doesn't let them go.
func BuiltinNetwork(name string) bool {
	return name == "bridge" || name == "host" || name == "none"
}

// Check reports what's wrong in the spec and writes its addresses plainly.
func (s *NetworkSpec) Check() error {
	if !ValidContainerName(s.Name) || BuiltinNetwork(s.Name) {
		return &NetworkError{Code: "bad_network_name", Message: "invalid network name: letters, digits, _ . and -"}
	}
	if s.Subnet == "" {
		if s.Gateway != "" {
			return &NetworkError{Code: "gateway_needs_subnet", Message: "a gateway needs a subnet"}
		}
		return nil
	}
	p, err := netip.ParsePrefix(s.Subnet)
	if err != nil || !p.Addr().Is4() || p.Bits() < 8 || p.Bits() > 29 {
		return &NetworkError{Code: "bad_subnet", Message: "invalid subnet: try 172.30.0.0/24"}
	}
	p = p.Masked()
	s.Subnet = p.String()
	if s.Gateway != "" {
		g, err := netip.ParseAddr(s.Gateway)
		if err != nil || !p.Contains(g) || g == p.Addr() || !p.Contains(g.Next()) {
			return &NetworkError{Code: "bad_gateway_address", Message: "the gateway must be an address of the subnet"}
		}
		s.Gateway = g.String()
	}
	return nil
}

// overlap names the interface whose network the subnet covers. Docker accepts
// the server's own network, and the server then can't be reached from it.
func (s NetworkSpec) overlap(ifaces map[string][]netip.Prefix) string {
	p, err := netip.ParsePrefix(s.Subnet)
	if err != nil {
		return ""
	}
	for name, list := range ifaces {
		for _, a := range list {
			if a.Overlaps(p) {
				return name
			}
		}
	}
	return ""
}

// CheckHere is Check, and that the server doesn't use the subnet itself.
func (s *NetworkSpec) CheckHere() error {
	if err := s.Check(); err != nil || s.Subnet == "" {
		return err
	}
	ifs, err := net.Interfaces()
	if err != nil {
		return err
	}
	used := map[string][]netip.Prefix{}
	for _, i := range ifs {
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			if p, err := netip.ParsePrefix(a.String()); err == nil {
				used[i.Name] = append(used[i.Name], p)
			}
		}
	}
	if name := s.overlap(used); name != "" {
		return &NetworkError{Code: "subnet_taken", Message: "this subnet is already used by " + name, Iface: name}
	}
	return nil
}

func (s NetworkSpec) createBody() json.RawMessage {
	body := map[string]any{
		"Name":           s.Name,
		"Driver":         "bridge",
		"Internal":       s.Internal,
		"CheckDuplicate": true, // older Docker accepts two networks with one name
		"Labels":         map[string]string{"desktop-ultra.created": "1"},
	}
	if s.Subnet != "" {
		c := map[string]string{"Subnet": s.Subnet}
		if s.Gateway != "" {
			c["Gateway"] = s.Gateway
		}
		body["IPAM"] = map[string]any{"Config": []any{c}}
	}
	b, _ := json.Marshal(body)
	return b
}

func CreateNetwork(ctx context.Context, s NetworkSpec) error {
	if err := s.CheckHere(); err != nil {
		return err
	}
	return post(ctx, "/networks/create", s.createBody())
}

func (l NetworkLink) Check() error {
	if !ValidContainerName(l.Network) || !ValidContainerName(l.Container) {
		return errors.New("invalid network or container")
	}
	return nil
}

func LinkNetwork(ctx context.Context, l NetworkLink) error {
	if err := l.Check(); err != nil {
		return err
	}
	verb := "disconnect"
	if l.Connect {
		verb = "connect"
	}
	b, _ := json.Marshal(map[string]string{"Container": l.Container})
	return post(ctx, "/networks/"+l.Network+"/"+verb, b)
}

func post(ctx context.Context, path string, body json.RawMessage) error {
	res, err := Do(ctx, Request{Method: "POST", Path: path, Body: body})
	if err != nil {
		return err
	}
	return res.Err()
}
