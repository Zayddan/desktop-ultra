package monitor

import (
	"testing"

	"desktop-ultra/internal/sysmgr"
)

func TestPoolAlerts(t *testing.T) {
	got := poolAlerts([]sysmgr.Pool{
		{Kind: "raid", Name: "md0", State: sysmgr.PoolOK, Action: "check"},
		{Kind: "raid", Name: "md1", State: sysmgr.PoolDegraded},
		{Kind: "btrfs", Name: "/data", State: sysmgr.PoolErrors},
	})
	if len(got) != 2 || got[0].ID != "pool:degraded:raid:md1" || !got[0].Critical || got[1].ID != "pool:errors:btrfs:/data" || got[1].Critical {
		t.Fatalf("%+v", got)
	}
	rebuild := poolAlerts([]sysmgr.Pool{{Kind: "raid", Name: "md1", State: sysmgr.PoolDegraded, Action: "rebuild"}})
	if rebuild[0].ID != got[0].ID || rebuild[0].Code != "pool_rebuilding" {
		t.Errorf("%+v", rebuild)
	}
	r := DefaultRules()
	r.Pools.On = false
	if r.rule(got[0].ID).On {
		t.Error("not under the pools rule")
	}
}
