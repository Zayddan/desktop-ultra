package worker

import (
	"os"
	"regexp"
	"slices"
	"strings"
	"testing"
)

// What docs/apps.md promises for every 1.x ("What stays the same"). A name
// may be added here; taking one out breaks installed apps.
var (
	stableCalls = []string{
		"app.args", "app.close", "app.info", "app.open", "app.setTitle", "backend.fetch", "clipboard.write",
		"dialog.confirm", "dialog.folder", "dialog.open", "dialog.prompt", "dialog.save",
		"fs.list", "fs.mkdir", "fs.read", "fs.stat", "fs.write", "menus.set", "notify", "open", "widget.info",
	}
	stableEvents = []string{"locale", "menu", "theme", "widget"}
	stableErrors = []string{"no_permission", "not_saved", "invalid", "unavailable"}
)

func TestStableAppAPI(t *testing.T) {
	src, err := os.ReadFile("../../web/src/apps/appbridge.ts")
	if err != nil {
		t.Skip("the web sources aren't here")
	}
	bridge := string(src)
	var calls []string
	for _, m := range regexp.MustCompile(`call\("([a-zA-Z.]+)"`).FindAllStringSubmatch(appSDK, -1) {
		if !slices.Contains(calls, m[1]) {
			calls = append(calls, m[1])
		}
	}
	for _, c := range stableCalls {
		if !slices.Contains(calls, c) {
			t.Errorf("du-app.js no longer calls %s", c)
		}
		if !strings.Contains(bridge, `case "`+c+`"`) {
			t.Errorf("the desktop no longer answers %s", c)
		}
	}
	for _, c := range calls {
		if !slices.Contains(stableCalls, c) {
			t.Errorf("%s is new: add it to stableCalls and to docs/apps.md", c)
		}
	}
	for _, e := range stableEvents {
		if !strings.Contains(bridge, `event: "`+e+`"`) && !strings.Contains(readAll(t, "../../web/src/apps"), `event: "`+e+`"`) {
			t.Errorf("the desktop no longer sends %s", e)
		}
	}
	for _, c := range stableErrors {
		if !strings.Contains(bridge, `"`+c+`"`) {
			t.Errorf("error code %s is gone", c)
		}
	}
}

func readAll(t *testing.T, dir string) string {
	ents, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	var b strings.Builder
	for _, e := range ents {
		if !e.IsDir() {
			data, _ := os.ReadFile(dir + "/" + e.Name())
			b.Write(data)
		}
	}
	return b.String()
}
