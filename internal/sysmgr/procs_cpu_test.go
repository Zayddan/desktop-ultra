package sysmgr

import (
	"os"
	"testing"
	"time"
)

func TestCPUShare(t *testing.T) {
	for _, c := range []struct {
		prev, now uint64
		elapsed   time.Duration
		cpus      int
		want      float64
	}{
		{100, 380, 2 * time.Second, 4, 35}, // 1.4 cores of 4
		{0, 200, 2 * time.Second, 1, 100},
		{0, 210, 2 * time.Second, 1, 100}, // rounding never goes over
		{300, 100, 2 * time.Second, 4, 0}, // the pid was reused
		{0, 100, time.Second, 0, 100},
	} {
		if got := cpuShare(c.prev, c.now, c.elapsed, c.cpus); got != c.want {
			t.Errorf("%+v: %v", c, got)
		}
	}
}

func TestSampleTooSoonKeepsTheLastMeasure(t *testing.T) {
	if _, err := os.Stat("/proc/stat"); err != nil {
		t.Skip("no /proc")
	}
	s := NewSampler()
	if _, err := s.Sample(); err != nil {
		t.Fatal(err)
	}
	at, pid := time.Now(), os.Getpid()
	s.prevTime, s.cpu, s.procCPU[pid] = at, 42, 7
	snap, err := s.Sample()
	if err != nil {
		t.Fatal(err)
	}
	if snap.CPU != 42 || !s.prevTime.Equal(at) {
		t.Fatalf("measured again: %v", snap.CPU)
	}
	for _, p := range snap.Processes {
		if p.PID == pid && p.CPU != 7 {
			t.Fatalf("process: %v", p.CPU)
		}
	}
}
