package audit

import (
	"os"
	"strings"
	"testing"
)

func TestRecordRead(t *testing.T) {
	dir := t.TempDir()
	Record(dir, Entry{Kind: SignIn, User: "ana", Method: "passkey"})
	Record(dir, Entry{Kind: Action, User: "ana", Action: "Restarted nginx.service"})
	Record(dir, Entry{Kind: SignInFailed, From: "198.51.100.7"})
	all, err := Read(dir, 0)
	if err != nil || len(all) != 3 || all[0].Kind != SignInFailed || all[2].User != "ana" {
		t.Fatalf("newest first: %+v %v", all, err)
	}
	if st, _ := os.Stat(Path(dir)); st.Mode().Perm() != 0o600 {
		t.Errorf("mode %v", st.Mode().Perm())
	}
	acts, _ := Read(dir, 0, Action)
	if len(acts) != 1 || acts[0].Action != "Restarted nginx.service" {
		t.Errorf("kinds: %+v", acts)
	}

	// the previous file is read too once it rotates
	os.WriteFile(Path(dir), []byte(strings.Repeat(" ", maxSize+1)+"\n"), 0o600)
	Record(dir, Entry{Kind: Unlock, User: "ana"})
	if _, err := os.Stat(Path(dir) + ".1"); err != nil {
		t.Fatal("not rotated")
	}
	all, _ = Read(dir, 1)
	if len(all) != 1 || all[0].Kind != Unlock {
		t.Errorf("after rotation: %+v", all)
	}
}

func TestReadPastALongEntry(t *testing.T) {
	dir := t.TempDir()
	for _, action := range []string{strings.Repeat("x", 100_000), "after"} {
		if err := Record(dir, Entry{Kind: Action, Action: action}); err != nil {
			t.Fatal(err)
		}
	}
	all, err := Read(dir, 0)
	if err != nil || len(all) != 2 || all[0].Action != "after" {
		t.Fatalf("%d entries, %v", len(all), err)
	}
}
