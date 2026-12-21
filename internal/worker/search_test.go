package worker

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNameRank(t *testing.T) {
	for _, c := range []struct {
		name, q string
		rank    int
		ok      bool
	}{
		{"report.pdf", "report", 0, true},
		{"Report 2024.pdf", "report", 1, true},
		{"old-report.pdf", "report", 2, true},
		{"myreport.pdf", "report", 3, true},
		{"my_report.pdf", "my report", 0, true},
		{"budget-2024-final.xlsx", "2024 budget", 2, true},
		{"budget.xlsx", "budget 2024", 0, false},
		{"photo.jpg", "report", 0, false},
	} {
		rank, ok := nameRank(c.name, strings.Fields(c.q))
		if ok != c.ok || ok && rank != c.rank {
			t.Errorf("%s / %q: %d %v, want %d %v", c.name, c.q, rank, ok, c.rank, c.ok)
		}
	}
}

func search(t *testing.T, root, q string) ([]string, bool) {
	t.Helper()
	w := httptest.NewRecorder()
	(&handler{}).fsSearch(w, httptest.NewRequest("GET", "/api/fs/search?q="+url.QueryEscape(q)+"&root="+url.QueryEscape(root), nil))
	var res struct {
		Results   []entry
		Truncated bool
	}
	json.Unmarshal(w.Body.Bytes(), &res)
	var names []string
	for _, e := range res.Results {
		rel, _ := filepath.Rel(root, e.Path)
		names = append(names, filepath.ToSlash(rel))
	}
	return names, res.Truncated
}

func TestSearchNearestAndBest(t *testing.T) {
	root := t.TempDir()
	// a big tree first in order, full of near misses
	for i := range 300 {
		d := filepath.Join(root, "aaa", fmt.Sprintf("d%03d", i), "deep")
		os.MkdirAll(d, 0o755)
		os.WriteFile(filepath.Join(d, "invoice-copy.txt"), nil, 0o644)
	}
	os.MkdirAll(filepath.Join(root, "zz", "node_modules", "invoice"), 0o755)
	os.MkdirAll(filepath.Join(root, ".cache"), 0o755)
	os.WriteFile(filepath.Join(root, ".cache", "invoice.pdf"), nil, 0o644)
	os.MkdirAll(filepath.Join(root, "zz", "Documents"), 0o755)
	os.WriteFile(filepath.Join(root, "zz", "Documents", "invoice.pdf"), nil, 0o644)

	names, truncated := search(t, root, "invoice")
	if len(names) == 0 || names[0] != "zz/Documents/invoice.pdf" {
		t.Fatalf("first = %v, want zz/Documents/invoice.pdf", names[:min(3, len(names))])
	}
	if !truncated || len(names) != maxSearchResults {
		t.Errorf("%d results, truncated %v", len(names), truncated)
	}
	for _, n := range names {
		if filepath.Base(filepath.Dir(n)) == "node_modules" || n == ".cache/invoice.pdf" {
			t.Errorf("found %s", n)
		}
	}
}
