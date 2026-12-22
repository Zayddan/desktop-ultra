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
		req        docker.Request
		code, want string
	}{
		{docker.Request{Method: "POST", Path: "/images/create", Query: url.Values{"fromImage": {"nginx"}, "tag": {"1.27"}}}, "image_pulled", "Pulled image nginx:1.27"},
		{docker.Request{Method: "DELETE", Path: "/images/sha256:abc"}, "image_removed", "Removed image sha256:abc"},
		{docker.Request{Method: "POST", Path: "/volumes/prune"}, "volumes_pruned", "Removed unused volumes"},
		{docker.Request{Method: "DELETE", Path: "/volumes/data"}, "volume_removed", "Removed volume data"},
	} {
		if code, _, got := dockerAction(ctx, c.req); code != c.code || got != c.want {
			t.Errorf("%s %s: %s %q", c.req.Method, c.req.Path, code, got)
		}
	}
}
