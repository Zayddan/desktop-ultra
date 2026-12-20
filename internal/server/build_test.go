package server

import (
	"testing"
	"testing/fstest"
)

func TestEntryScript(t *testing.T) {
	page := `<head><script type="module" crossorigin src="/assets/index-CWSBKBQW.js"></script>
<link rel="modulepreload" crossorigin href="/assets/vendor-AAA.js"></head>`
	if got := entryScript(fstest.MapFS{"index.html": {Data: []byte(page)}}); got != "/assets/index-CWSBKBQW.js" {
		t.Errorf("entryScript = %q", got)
	}
	if got := entryScript(fstest.MapFS{}); got != "" {
		t.Errorf("no page: entryScript = %q, want empty", got)
	}
}
