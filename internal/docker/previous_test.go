package docker

import (
	"reflect"
	"testing"
)

func TestFindPrevious(t *testing.T) {
	tag := func(name, ref, at string) string { return PreviousRepo + ":" + name + "." + refHash(ref) + "." + at }
	images := []Image{
		{ID: "a", Created: 1, RepoTags: []string{tag("web", "nginx:alpine", "1700000000")}},
		{ID: "b", Created: 2, RepoTags: []string{"nginx:alpine", tag("web", "nginx:alpine", "1800000000"), tag("my.app", "nginx:alpine", "1800000000")}},
		{ID: "c", RepoTags: []string{tag("web", "nginx:1.25", "1900000000"), PreviousRepo + ":odd"}},
	}
	id := func(name, ref, current string) string {
		if p := FindPrevious(images, name, ref, current); p != nil {
			return p.ID
		}
		return ""
	}
	for _, c := range []struct{ name, ref, current, want string }{
		{"web", "nginx:alpine", "new", "b"},
		{"web", "nginx:alpine", "b", "a"},
		{"my.app", "nginx:alpine", "new", "b"},
		{"my.app", "nginx:alpine", "b", ""},
		{"web", "nginx:1.26", "new", ""},
		{"app", "nginx:alpine", "new", ""},
	} {
		if got := id(c.name, c.ref, c.current); got != c.want {
			t.Errorf("%s from %s running %s: %q, want %q", c.name, c.ref, c.current, got, c.want)
		}
	}
	if name, ok := PreviousOf(images[1].RepoTags[2]); !ok || name != "my.app" {
		t.Errorf("kept for %q", name)
	}
}

func TestKeepVolumes(t *testing.T) {
	host := map[string]any{
		"Binds":  []any{"named:/config/:rw", "/srv:/srv"},
		"Mounts": []any{map[string]any{"Type": "volume", "Target": "/cache"}},
	}
	keepVolumes(host, []mountPoint{
		{"volume", "named", "/config", true},
		{"bind", "", "/srv", true},
		{"volume", "anon1", "/data", true},
		{"volume", "anon2", "/cache", true},
		{"volume", "anon3", "/ro", false},
	})
	if want := []any{"named:/config/:rw", "/srv:/srv", "anon1:/data", "anon3:/ro:ro"}; !reflect.DeepEqual(host["Binds"], want) {
		t.Errorf("binds %v", host["Binds"])
	}
	if m := host["Mounts"].([]any)[0].(map[string]any); m["Source"] != "anon2" {
		t.Errorf("mounts %v", m)
	}
	empty := map[string]any{"Binds": nil}
	keepVolumes(empty, nil)
	if empty["Binds"] != nil {
		t.Errorf("binds made up: %v", empty)
	}
}
