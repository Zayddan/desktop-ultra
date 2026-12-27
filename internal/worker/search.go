package worker

import (
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	maxSearchResults = 100
	// more than shown, so that the best ones can be picked
	maxSearchMatches = 1000
	maxSearchVisits  = 2_000_000
	searchTimeout    = 5 * time.Second
	// the whole server is asked for on purpose, and has far more to read
	serverSearchTimeout = 15 * time.Second
	searchWorkers       = 8
)

// folders that hold thousands of files nobody looks for by name
var skipDirs = map[string]bool{
	"node_modules": true, "__pycache__": true, "site-packages": true, "dist-packages": true,
}

// whole filesystems of the kernel's, under /
var skipRoots = map[string]bool{"/proc": true, "/sys": true, "/dev": true, "/run": true}

type match struct {
	e     entry
	rank  int
	depth int
}

// fsSearch finds names containing every word of q (case-insensitive) under
// root (default home), skipping hidden folders. Folders are read level by
// level, the nearest first, so a deep tree can't use the whole budget
// before the rest is seen.
func (h *handler) fsSearch(w http.ResponseWriter, r *http.Request) {
	terms := strings.Fields(strings.ToLower(r.URL.Query().Get("q")))
	if len(terms) == 0 {
		writeJSON(w, http.StatusOK, map[string]any{"results": []entry{}})
		return
	}
	root := h.env.Home
	if rt := r.URL.Query().Get("root"); rt != "" {
		p, err := absPath(rt)
		if err != nil {
			writeErr(w, err)
			return
		}
		root = p
	}
	timeout := searchTimeout
	if root == "/" {
		timeout = serverSearchTimeout
	}
	deadline := time.Now().Add(timeout)
	if dl, ok := r.Context().Deadline(); ok && dl.Before(deadline) {
		deadline = dl
	}

	var (
		mu      sync.Mutex
		matches []match
		visits  int
	)
	full := func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(matches) >= maxSearchMatches || visits >= maxSearchVisits
	}
	truncated := false
	level := []string{root}
	for depth := 1; len(level) > 0; depth++ {
		if time.Now().After(deadline) || r.Context().Err() != nil || full() {
			truncated = true
			break
		}
		var next []string
		jobs := make(chan string)
		var wg sync.WaitGroup
		for range min(searchWorkers, len(level)) {
			wg.Add(1)
			go func() {
				defer wg.Done()
				for dir := range jobs {
					des, err := os.ReadDir(dir)
					if err != nil {
						continue
					}
					var subs []string
					var found []match
					for _, de := range des {
						name := de.Name()
						if strings.HasPrefix(name, ".") {
							continue
						}
						p := filepath.Join(dir, name)
						if de.IsDir() && !skipDirs[name] && !skipRoots[p] {
							subs = append(subs, p)
						}
						if rank, ok := nameRank(name, terms); ok {
							found = append(found, match{entry{Name: name, Path: p}, rank, depth})
						}
					}
					mu.Lock()
					visits += len(des)
					matches = append(matches, found...)
					next = append(next, subs...)
					mu.Unlock()
				}
			}()
		}
		for _, dir := range level {
			if time.Now().After(deadline) || full() {
				truncated = true
				break
			}
			jobs <- dir
		}
		close(jobs)
		wg.Wait()
		sort.Strings(next) // the same results from one search to the next
		level = next
	}

	sort.SliceStable(matches, func(i, j int) bool {
		a, b := matches[i], matches[j]
		if a.rank != b.rank {
			return a.rank < b.rank
		}
		if a.depth != b.depth {
			return a.depth < b.depth
		}
		return strings.ToLower(a.e.Name) < strings.ToLower(b.e.Name)
	})
	if len(matches) > maxSearchResults {
		matches = matches[:maxSearchResults]
		truncated = true
	}
	results := make([]entry, len(matches))
	for i, m := range matches {
		results[i] = makeEntry(filepath.Dir(m.e.Path), m.e.Name)
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results, "truncated": truncated})
}

// nameRank says whether name has every term, and how well it matches:
// 0 the whole name (without its extension), 1 its start, 2 the start of a
// word in it, 3 anywhere. Separators (space - _ .) don't count, so "my
// report" finds my_report.pdf.
func nameRank(name string, terms []string) (int, bool) {
	lower := strings.ToLower(name)
	flat := flatten(lower)
	rank := 0
	for _, t := range terms {
		i := strings.Index(lower, t)
		if i < 0 {
			ft := flatten(t)
			if ft == "" || !strings.Contains(flat, ft) {
				return 0, false
			}
			rank = max(rank, 3)
			continue
		}
		switch {
		case i == 0:
			rank = max(rank, 1)
		case strings.ContainsRune(" -_.([", rune(lower[i-1])):
			rank = max(rank, 2)
		default:
			rank = max(rank, 3)
		}
	}
	whole := strings.Join(terms, " ")
	stem := strings.TrimSuffix(lower, filepath.Ext(lower))
	if lower == whole || stem == whole || flatten(stem) == flatten(whole) {
		rank = 0
	}
	return rank, true
}

func flatten(s string) string {
	return strings.Map(func(r rune) rune {
		if strings.ContainsRune(" -_.", r) {
			return -1
		}
		return r
	}, s)
}
