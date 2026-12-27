package safefile

import (
	"bytes"
	"os"
	"path/filepath"
	"sync"
	"testing"
)

func TestWriteTogether(t *testing.T) {
	dir := t.TempDir()
	p := filepath.Join(dir, "a.json")
	var wg sync.WaitGroup
	for i := range 20 {
		wg.Go(func() {
			if err := Write(p, bytes.Repeat([]byte{byte('a' + i)}, 1000*(i+1)), 0o600); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	if n := int(b[0]-'a') + 1; len(b) != 1000*n || len(bytes.Trim(b, string(b[:1]))) != 0 {
		t.Fatalf("mixed: %d bytes starting with %c", len(b), b[0])
	}
	if des, _ := os.ReadDir(dir); len(des) != 1 {
		t.Fatalf("left behind: %v", des)
	}
}
