//go:build unix

package sysmgr

import (
	"context"
	"os"
	"path/filepath"
	"testing"
)

func TestDirUsage(t *testing.T) {
	dir := t.TempDir()
	big := make([]byte, 1<<20)
	for i := range big {
		big[i] = byte(i) // not sparse
	}
	os.MkdirAll(filepath.Join(dir, "videos", "2024"), 0o755)
	os.WriteFile(filepath.Join(dir, "videos", "2024", "a.mp4"), big, 0o644)
	os.WriteFile(filepath.Join(dir, "videos", "b.mp4"), big, 0o644)
	os.Link(filepath.Join(dir, "videos", "b.mp4"), filepath.Join(dir, "videos", "b-again.mp4"))
	os.MkdirAll(filepath.Join(dir, "docs"), 0o755)
	os.WriteFile(filepath.Join(dir, "docs", "small.txt"), []byte("hi"), 0o644)
	os.WriteFile(filepath.Join(dir, "notes.txt"), big[:100<<10], 0o644)

	u, err := DirUsage(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(u.Items) != 3 || u.Items[0].Name != "videos" || u.Items[1].Name != "notes.txt" || u.Items[2].Name != "docs" {
		t.Fatalf("items = %+v", u.Items)
	}
	v := u.Items[0]
	// two files of 1 MiB: the hard link isn't counted twice
	if v.Size < 2<<20 || v.Size > 2<<20+64<<10 || v.Files != 2 || !v.Dir {
		t.Errorf("videos = %+v", v)
	}
	if u.Size < v.Size+u.Items[1].Size+u.Items[2].Size {
		t.Errorf("total %d is less than its items", u.Size)
	}
	if u.Unreadable != 0 || u.Partial {
		t.Errorf("unreadable %d, partial %v", u.Unreadable, u.Partial)
	}

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if u, err := DirUsage(ctx, dir); err != nil || !u.Partial {
		t.Errorf("cancelled: %v %v", u, err)
	}
}
