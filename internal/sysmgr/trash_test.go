//go:build unix

package sysmgr

import (
	"os"
	"path/filepath"
	"testing"
)

func TestDeleteTrashed(t *testing.T) {
	base := t.TempDir()
	files, kept := filepath.Join(base, "files"), filepath.Join(base, "kept")
	for _, d := range []string{filepath.Join(files, "a", "b"), kept} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(kept, "f"), nil, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(kept, filepath.Join(files, "link")); err != nil {
		t.Fatal(err)
	}
	me := uint32(os.Getuid())

	if err := DeleteTrashed(files, me+1, []string{"a"}); err == nil {
		t.Error("deleted from another account's folder")
	}
	for _, name := range []string{"", ".", "..", "../kept", "a/b"} {
		if err := DeleteTrashed(files, me, []string{name}); err == nil {
			t.Errorf("accepted %q", name)
		}
	}
	if err := DeleteTrashed(files, me, []string{"a", "link", "gone"}); err != nil {
		t.Fatal(err)
	}
	if left, _ := os.ReadDir(files); len(left) != 0 {
		t.Errorf("left: %v", left)
	}
	if _, err := os.Stat(filepath.Join(kept, "f")); err != nil {
		t.Error("followed a link out of the Trash")
	}
}

func TestMountUnder(t *testing.T) {
	mounts := map[string]bool{"/": true, "/t/nas/photos": true}
	for p, want := range map[string]string{
		"/t/nas": "/t/nas/photos", "/t/nas/photos": "/t/nas/photos", "/t/na": "", "/t/nas/photos/x": "",
	} {
		if got := mountUnder(mounts, p); got != want {
			t.Errorf("mountUnder(%q) = %q, want %q", p, got, want)
		}
	}
}
