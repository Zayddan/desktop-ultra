package docker

import (
	"encoding/json"
	"errors"
	"net/netip"
	"testing"
)

func TestNetworkSpecCheck(t *testing.T) {
	for _, c := range []struct {
		spec NetworkSpec
		code string
	}{
		{NetworkSpec{Name: "proxy"}, ""},
		{NetworkSpec{Name: "proxy", Subnet: "172.30.0.0/24", Gateway: "172.30.0.1"}, ""},
		{NetworkSpec{Name: ""}, "bad_network_name"},
		{NetworkSpec{Name: "host"}, "bad_network_name"},
		{NetworkSpec{Name: "a/../b"}, "bad_network_name"},
		{NetworkSpec{Name: "x", Gateway: "172.30.0.1"}, "gateway_needs_subnet"},
		{NetworkSpec{Name: "x", Subnet: "172.30.0.0"}, "bad_subnet"},
		{NetworkSpec{Name: "x", Subnet: "0.0.0.0/0"}, "bad_subnet"},
		{NetworkSpec{Name: "x", Subnet: "fd00::/64"}, "bad_subnet"},
		{NetworkSpec{Name: "x", Subnet: "172.30.0.0/24", Gateway: "172.31.0.1"}, "bad_gateway_address"},
		{NetworkSpec{Name: "x", Subnet: "172.30.0.0/24", Gateway: "172.30.0.0"}, "bad_gateway_address"},
		{NetworkSpec{Name: "x", Subnet: "172.30.0.0/24", Gateway: "172.30.0.255"}, "bad_gateway_address"},
	} {
		err := c.spec.Check()
		var ne *NetworkError
		if got := errors.As(err, &ne); got != (c.code != "") || got && ne.Code != c.code {
			t.Errorf("%+v: %v", c.spec, err)
		}
	}
	s := NetworkSpec{Name: "x", Subnet: "172.30.0.9/24"}
	if s.Check() != nil || s.Subnet != "172.30.0.0/24" {
		t.Errorf("subnet: %s", s.Subnet)
	}
}

func TestNetworkOverlap(t *testing.T) {
	ifs := map[string][]netip.Prefix{"eth0": {netip.MustParsePrefix("192.168.1.20/24")}}
	for subnet, want := range map[string]string{"192.168.1.0/24": "eth0", "192.168.0.0/16": "eth0", "192.168.2.0/24": "", "": ""} {
		if got := (NetworkSpec{Subnet: subnet}).overlap(ifs); got != want {
			t.Errorf("%s: %q", subnet, got)
		}
	}
}

func TestNetworkBody(t *testing.T) {
	var b struct {
		Name, Driver string
		Internal     bool
		IPAM         *struct{ Config []map[string]string }
	}
	json.Unmarshal(NetworkSpec{Name: "db", Subnet: "172.30.0.0/24", Internal: true}.createBody(), &b)
	if b.Name != "db" || b.Driver != "bridge" || !b.Internal || b.IPAM == nil || b.IPAM.Config[0]["Subnet"] != "172.30.0.0/24" {
		t.Errorf("%+v", b)
	}
}
