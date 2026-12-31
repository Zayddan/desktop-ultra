package worker

import (
	"reflect"
	"testing"

	"desktop-ultra/internal/sysmgr"
)

func TestKeepPorts(t *testing.T) {
	for _, c := range []struct {
		listen, proxy, browser string
		want                   []sysmgr.KeepPort
	}{
		{":8443", "", "8443", []sysmgr.KeepPort{{Port: 8443}, {Port: 8443}}},
		{"127.0.0.1:8443", "1", "443", []sysmgr.KeepPort{{Port: 443}}},
		{"172.17.0.1:8443", "1", "443", []sysmgr.KeepPort{{Port: 8443, From: dockerNets}, {Port: 443}}},
		{"10.8.0.1:8443", "", "8443", []sysmgr.KeepPort{{Port: 8443}, {Port: 8443}}},
	} {
		t.Setenv("DU_LISTEN", c.listen)
		t.Setenv("DU_BEHIND_PROXY", c.proxy)
		if got := keepPorts(c.browser, false); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s proxy=%q: %+v", c.listen, c.proxy, got)
		}
	}
	t.Setenv("DU_LISTEN", "127.0.0.1:8443")
	if got := keepPorts("8443", true); !reflect.DeepEqual(got, []sysmgr.KeepPort{{Port: 8443}, {SSH: true}}) {
		t.Errorf("through an SSH tunnel: %+v", got)
	}
}
