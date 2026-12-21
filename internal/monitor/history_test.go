package monitor

import (
	"path/filepath"
	"testing"
	"time"
)

func TestHistoryBucketsAndReload(t *testing.T) {
	dir := t.TempDir()
	h := NewHistory(dir)
	now := time.Unix(1_800_000_000, 0)
	now = now.Add(-time.Duration(now.Unix()%300) * time.Second)
	for i := 10; i >= 1; i-- {
		var s sample
		s.t = now.Add(-time.Duration(i) * time.Minute).Unix()
		s.v[0] = float32(i)
		h.samples = append(h.samples, s)
	}
	h.dirty = true

	r, ok := h.Query("24h", now)
	if !ok {
		t.Fatal("24h refused")
	}
	if len(r.Points) != 2 {
		t.Fatalf("points = %d, want 2 buckets of 5 minutes", len(r.Points))
	}
	if r.Points[0].Avg[0] != 8 || r.Points[0].Max[0] != 10 {
		t.Errorf("first bucket avg %v max %v, want 8 and 10", r.Points[0].Avg[0], r.Points[0].Max[0])
	}
	if _, ok := h.Query("2y", now); ok {
		t.Error("an unknown range was accepted")
	}

	h.Save()
	again := &History{path: filepath.Join(dir, "history.dat")}
	if err := again.load(); err != nil {
		t.Fatal(err)
	}
	if len(again.samples) != 10 {
		t.Fatalf("reloaded %d samples", len(again.samples))
	}
}

func TestHistoryRecordsRates(t *testing.T) {
	h := NewHistory(t.TempDir())
	t0 := time.Now()
	h.record(t0)
	h.record(t0.Add(time.Minute))
	if len(h.samples) != 1 {
		t.Fatalf("samples = %d, want 1 (the first reading gives no rate)", len(h.samples))
	}
	h.record(t0.Add(30 * time.Second))
	if len(h.samples) != 1 {
		t.Error("a sample earlier than the last one was kept")
	}
}

func TestAverage(t *testing.T) {
	h := &History{}
	now := time.Unix(1_800_000_000, 0)
	for i := 20; i >= 1; i-- {
		var s sample
		s.t = now.Add(-time.Duration(i) * time.Minute).Unix()
		s.v[0] = 50
		if i <= 10 {
			s.v[0] = 95
		}
		h.samples = append(h.samples, s)
	}
	avg, n := h.Average("cpu", 10*time.Minute, now)
	if n != 9 || avg != 95 {
		t.Errorf("avg %v over %d samples, want 95 over 9", avg, n)
	}
}
