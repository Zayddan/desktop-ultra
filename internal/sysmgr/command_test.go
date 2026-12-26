package sysmgr

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestPackageQueriesEndCleanly(t *testing.T) {
	dir := t.TempDir()
	started, closed := filepath.Join(dir, "started"), filepath.Join(dir, "closed")
	script := "#!/bin/sh\ntrap 'touch " + closed + "; exit' TERM\ntouch " + started + "\nwhile :; do sleep 0.05; done\n"
	if err := os.WriteFile(filepath.Join(dir, "rpm"), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", dir+":"+os.Getenv("PATH"))
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cmd := command(ctx, "rpm", "-qa")
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 100; i++ {
		if _, err := os.Stat(started); err == nil {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	cancel()
	cmd.Wait()
	if _, err := os.Stat(closed); err != nil {
		t.Error("rpm was killed before it could close its database")
	}
}
