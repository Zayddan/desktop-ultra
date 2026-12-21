//go:build unix

package sysmgr

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"syscall"
)

const usageWorkers = 8

type inode struct{ dev, ino uint64 }

// DirUsage measures the space each item of dir takes on the disk, like
// du -x: blocks really used, hard links once, other filesystems left out.
func DirUsage(ctx context.Context, dir string) (*Usage, error) {
	dir = filepath.Clean(dir)
	var st syscall.Stat_t
	if err := syscall.Stat(dir, &st); err != nil {
		return nil, &os.PathError{Op: "stat", Path: dir, Err: err}
	}
	if st.Mode&syscall.S_IFMT != syscall.S_IFDIR {
		return nil, errors.New(dir + " is not a folder")
	}
	dev := uint64(st.Dev)
	des, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}

	u := &Usage{Path: dir}
	items := make([]UsageItem, len(des))
	sizes := make([]int64, len(des))
	files := make([]int, len(des))

	type task struct {
		path string
		item int
	}
	var (
		mu      sync.Mutex
		cond    = sync.NewCond(&mu)
		queue   []task
		active  int
		seen    = map[inode]bool{}
		blocked int
	)
	// counts one entry; true if it is a folder to read
	add := func(p string, item int) bool {
		var s syscall.Stat_t
		if syscall.Lstat(p, &s) != nil {
			return false
		}
		isDir := s.Mode&syscall.S_IFMT == syscall.S_IFDIR
		if uint64(s.Dev) != dev {
			return false
		}
		mu.Lock()
		defer mu.Unlock()
		if !isDir && s.Nlink > 1 {
			k := inode{uint64(s.Dev), uint64(s.Ino)}
			if seen[k] {
				return false
			}
			seen[k] = true
		}
		sizes[item] += int64(s.Blocks) * 512
		if !isDir {
			files[item]++
		}
		return isDir
	}

	for i, de := range des {
		p := filepath.Join(dir, de.Name())
		items[i] = UsageItem{Name: de.Name(), Path: p, Dir: de.IsDir()}
		if de.IsDir() {
			var s syscall.Stat_t
			if syscall.Lstat(p, &s) == nil && uint64(s.Dev) != dev {
				items[i].Mount = true
				continue
			}
		}
		if add(p, i) {
			queue = append(queue, task{p, i})
		}
	}

	var wg sync.WaitGroup
	for range usageWorkers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for {
				mu.Lock()
				for len(queue) == 0 && active > 0 && ctx.Err() == nil {
					cond.Wait()
				}
				if len(queue) == 0 || ctx.Err() != nil {
					cond.Broadcast()
					mu.Unlock()
					return
				}
				t := queue[len(queue)-1]
				queue = queue[:len(queue)-1]
				active++
				mu.Unlock()

				var subs []task
				des, err := os.ReadDir(t.path)
				for _, de := range des {
					p := filepath.Join(t.path, de.Name())
					if add(p, t.item) {
						subs = append(subs, task{p, t.item})
					}
				}

				mu.Lock()
				if err != nil {
					blocked++
				}
				queue = append(queue, subs...)
				active--
				cond.Broadcast()
				mu.Unlock()
			}
		}()
	}
	// wakes the workers when the request is cancelled
	stop := context.AfterFunc(ctx, func() {
		mu.Lock()
		cond.Broadcast()
		mu.Unlock()
	})
	wg.Wait()
	stop()

	for i := range items {
		items[i].Size = sizes[i]
		items[i].Files = files[i]
		u.Size += sizes[i]
	}
	u.Size += int64(st.Blocks) * 512
	u.Unreadable = blocked
	u.Partial = ctx.Err() != nil
	sort.SliceStable(items, func(i, j int) bool { return items[i].Size > items[j].Size })
	if len(items) > maxUsageItems {
		for _, it := range items[maxUsageItems:] {
			u.Others++
			u.OthersSize += it.Size
		}
		items = items[:maxUsageItems]
	}
	u.Items = items
	return u, nil
}
