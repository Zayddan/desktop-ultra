package docker

import (
	"reflect"
	"testing"
)

func TestOwnConfig(t *testing.T) {
	c := map[string]any{
		"Hostname": "0123456789ab",
		"Env":      []any{"PATH=/usr/bin", "NGINX_VERSION=1.25", "TZ=Europe/Paris"},
		"Cmd":      []any{"nginx", "-g", "daemon off;"},
		"Labels":   map[string]any{"maintainer": "nginx", "mine": "1"},
		"Image":    "nginx:alpine",
	}
	image := map[string]any{
		"Env":    []any{"PATH=/usr/bin", "NGINX_VERSION=1.25"},
		"Cmd":    []any{"nginx", "-g", "daemon off;"},
		"Labels": map[string]any{"maintainer": "nginx"},
	}
	got := ownConfig(c, image, "0123456789abcdef")
	if _, ok := got["Hostname"]; ok {
		t.Error("the default hostname was kept")
	}
	if _, ok := got["Cmd"]; ok {
		t.Error("the image's command was kept")
	}
	if !reflect.DeepEqual(got["Env"], []any{"TZ=Europe/Paris"}) {
		t.Errorf("env %v", got["Env"])
	}
	if !reflect.DeepEqual(got["Labels"], map[string]any{"mine": "1"}) {
		t.Errorf("labels %v", got["Labels"])
	}
	c["Hostname"] = "media"
	if got := ownConfig(c, image, "0123456789abcdef"); got["Hostname"] != "media" {
		t.Error("a chosen hostname was dropped")
	}
}

func TestSplitNetworks(t *testing.T) {
	nets := map[string]map[string]any{
		"bridge": {"Aliases": nil, "IPAMConfig": nil},
		"proxy":  {"Aliases": []any{"0123456789ab", "web"}, "IPAMConfig": map[string]any{"IPv4Address": "172.20.0.5"}},
	}
	first, rest := splitNetworks("bridge", nets, "0123456789abcdef")
	if _, ok := first["bridge"]; !ok || len(first) != 1 {
		t.Fatalf("first %v", first)
	}
	p, _ := rest["proxy"].(map[string]any)
	if !reflect.DeepEqual(p["Aliases"], []any{"web"}) || p["IPAMConfig"] == nil {
		t.Fatalf("proxy %v", p)
	}
	if f, r := splitNetworks("host", nets, "x"); f != nil || r != nil {
		t.Fatal("host network given endpoints")
	}
}
