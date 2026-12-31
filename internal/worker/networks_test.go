package worker

import (
	"encoding/json"
	"testing"
)

func TestJoinNetworks(t *testing.T) {
	var nets []rawNetwork
	var cs []rawMember
	json.Unmarshal([]byte(`[{"Id":"b0","Name":"bridge","Driver":"bridge","IPAM":{"Config":[{"Subnet":"172.17.0.0/16","Gateway":"172.17.0.1"}]}},
	{"Id":"n1","Name":"shop_default","Driver":"bridge","Labels":{"com.docker.compose.project":"shop"},"IPAM":{"Config":[]}},
	{"Id":"n2","Name":"old","Driver":"bridge","IPAM":{"Config":null}}]`), &nets)
	json.Unmarshal([]byte(`[{"Id":"c1","Names":["/web"],"State":"running","NetworkSettings":{"Networks":{"shop_default":{"NetworkID":"n1","IPAddress":"172.18.0.2"}}}},
	{"Id":"c2","Names":["/db"],"State":"exited","NetworkSettings":{"Networks":{"shop_default":{"NetworkID":"","IPAddress":""}}}},
	{"Id":"c3","Names":["/ghost"],"State":"exited","NetworkSettings":{"Networks":{"old":{"NetworkID":"gone"}}}}]`), &cs)
	got := joinNetworks(nets, cs)
	if len(got) != 3 || got[0].Name != "old" || got[2].Name != "bridge" || !got[2].Builtin {
		t.Fatalf("%+v", got)
	}
	if len(got[0].Containers) != 0 {
		t.Errorf("a container of an earlier network with that name: %+v", got[0].Containers)
	}
	shop := got[1]
	if shop.Project != "shop" || len(shop.Containers) != 2 || shop.Containers[0].Name != "db" || shop.Containers[0].Running || shop.Containers[1].IP != "172.18.0.2" {
		t.Errorf("%+v", shop)
	}
}
