package monitor

import (
	"encoding/base64"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// Written by 0.4.0, the first version with alerts.
const alerts040 = `{
  "webhook": {
    "url": "https://hooks.example.com/x",
    "format": "json",
    "resolved": true,
    "template": "{\"text\": \"{{text}}\"}",
    "headers": "Authorization: Bearer abc"
  },
  "rules": {
    "cpu": {
      "on": false,
      "threshold": 90,
      "minutes": 10
    },
    "memory": {
      "on": true,
      "threshold": 90,
      "minutes": 30
    },
    "disk": {
      "on": true,
      "threshold": 75
    },
    "services": {
      "on": false
    },
    "containers": {
      "on": true
    },
    "images": {
      "on": false
    },
    "security": {
      "on": true
    },
    "updates": {
      "on": true
    },
    "reboot": {
      "on": true
    }
  }
}
`

func TestOldAlerts(t *testing.T) {
	path := filepath.Join(t.TempDir(), "alerts.json")
	os.WriteFile(path, []byte(alerts040), 0o600)
	want := File{
		Webhook: Webhook{URL: "https://hooks.example.com/x", Format: "json", Resolved: true, Template: `{"text": "{{text}}"}`, Headers: "Authorization: Bearer abc"},
		Rules:   DefaultRules(), // the kinds added since are at their defaults
	}
	want.Rules.CPU.On = false
	want.Rules.Memory.Minutes = 30
	want.Rules.Disk.Threshold = 75
	want.Rules.Services.On = false
	want.Rules.Updates.On = true
	for _, step := range []string{"read", "saved again"} {
		f, err := LoadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if f != want {
			t.Errorf("%s: %+v, want %+v", step, f, want)
		}
		if err := SaveFile(path, f); err != nil {
			t.Fatal(err)
		}
	}
}

func TestBadRuleAlone(t *testing.T) {
	path := filepath.Join(t.TempDir(), "alerts.json")
	os.WriteFile(path, []byte(`{"webhook":{"url":"https://hooks.example.com/x","format":"slack"},
		"rules":{"cpu":{"on":false,"threshold":5,"minutes":20},"memory":{"on":true,"threshold":80,"minutes":0},"disk":{"on":true,"threshold":70},"images":{"on":true}}}`), 0o600)
	f, err := LoadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	want := DefaultRules()
	want.CPU = Rule{On: false, Threshold: 90, Minutes: 20}
	want.Memory = Rule{On: true, Threshold: 80, Minutes: 10}
	want.Disk.Threshold = 70
	want.Images.On = true
	if f.Rules != want || f.Webhook.Format != "slack" {
		t.Errorf("%+v, want %+v", f, want)
	}
	if err := f.Rules.Validate(); err != nil {
		t.Error(err)
	}
}

// a slip while editing the file by hand
func TestAlertsKeptWhileUnreadable(t *testing.T) {
	path := filepath.Join(t.TempDir(), "alerts.json")
	os.WriteFile(path, []byte(alerts040), 0o600)
	w := &Watcher{path: path, rules: DefaultRules()}
	w.reload()
	os.WriteFile(path, []byte(alerts040[:200]), 0o600)
	os.Chtimes(path, time.Now(), time.Now().Add(time.Minute))
	w.reload()
	if w.hook.URL == "" || w.rules.Disk.Threshold != 75 || !w.status.Set {
		t.Errorf("lost: %+v %+v", w.hook, w.rules)
	}
}

// Written by 0.4.0: three samples, a minute apart.
const history040 = "RFVIMQDSSWsAAAAAAACAPwAAAEAAAEBAAACAQAAAoEAAAMBAAADgQDzSSWsAAAAAAAAAQAAAAEAAAEBAAACAQAAAoEAAAMBAAADgQHjSSWsAAAAAAABAQAAAAEAAAEBAAACAQAAAoEAAAMBAAADgQA=="

func TestOldHistory(t *testing.T) {
	b, err := base64.StdEncoding.DecodeString(history040)
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, "history.dat"), b, 0o600)
	h := &History{path: filepath.Join(dir, "history.dat")}
	if err := h.load(); err != nil {
		t.Fatal(err)
	}
	if len(h.samples) != 3 {
		t.Fatalf("%d samples", len(h.samples))
	}
	for i, s := range h.samples {
		if want := (sample{t: 1_800_000_000 + int64(i)*60, v: [nVals]float32{float32(i + 1), 2, 3, 4, 5, 6, 7}}); s != want {
			t.Errorf("%+v, want %+v", s, want)
		}
	}
}
