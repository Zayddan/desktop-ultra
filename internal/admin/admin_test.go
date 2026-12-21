package admin

import (
	"context"
	"net/url"
	"testing"

	"desktop-ultra/internal/docker"
)

func TestActionNames(t *testing.T) {
	for in, want := range map[string]string{"start": "Started", "stop": "Stopped", "restart": "Restarted", "enable": "Enabled", "disable": "Disabled", "unmask": "Unmasked", "kill": "Killed", "pause": "Paused"} {
		if got := unitVerb(in); got != want {
			t.Errorf("%s: %s", in, got)
		}
	}
	ctx := context.Background()
	for _, c := range []struct {
		req  docker.Request
		want string
	}{
		{docker.Request{Method: "POST", Path: "/images/create", Query: url.Values{"fromImage": {"nginx"}, "tag": {"1.27"}}}, "Pulled image nginx:1.27"},
		{docker.Request{Method: "DELETE", Path: "/images/sha256:abc"}, "Removed image sha256:abc"},
		{docker.Request{Method: "POST", Path: "/volumes/prune"}, "Removed unused volumes"},
		{docker.Request{Method: "DELETE", Path: "/volumes/data"}, "Removed volume data"},
	} {
		if got := dockerAction(ctx, c.req); got != c.want {
			t.Errorf("%s %s: %q", c.req.Method, c.req.Path, got)
		}
	}
}
