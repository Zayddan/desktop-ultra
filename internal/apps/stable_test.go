package apps

import (
	"slices"
	"testing"
)

// Every field and permission docs/apps.md promises for every 1.x ("What
// stays the same"): this manifest must always load.
func TestStableManifest(t *testing.T) {
	dir := app(t, `{
		"id": "com.example.notes", "name": "Notes", "version": "1.0.0", "requires": "0.6.0",
		"description": "Quick notes.", "author": "Ada Example", "homepage": "https://example.com", "license": "MIT", "icon": "icon.svg",
		"app": {"entry": "index.html", "width": 720, "height": 520, "dock": true},
		"backend": {"command": ["./server", "-v"]},
		"permissions": ["fs.read", "fs.write", "open", "notify", "dialog", "clipboard", "network", "backend", "account"],
		"opens": [{"extensions": ["txt", "md"]}, {"folders": true, "label": "Make Notes Here"}],
		"widgets": [{"id": "recent", "name": "Recent", "description": "The last ones", "entry": "index.html", "sizes": ["small", "medium", "large"]}],
		"translations": {"fr": {"name": "Notes", "description": "Des notes.", "widgets": {"recent": {"name": "Récentes", "description": "Les dernières"}}}}
	}`)
	write(t, dir, "icon.svg", "<svg/>")
	write(t, dir, "server", "#!/bin/sh\n")
	m, err := Load(dir)
	if err != nil {
		t.Fatal(err)
	}
	if !m.FullAccount() || len(m.Permissions) != 9 {
		t.Errorf("permissions: %v", m.Permissions)
	}
	for p := range Permissions {
		if !slices.Contains(m.Permissions, p) {
			t.Errorf("%s is new: add it here and to docs/apps.md", p)
		}
	}
}
