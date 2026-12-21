// Package monitor runs in the daemon, whoever is signed in or not: it keeps
// a week of system history for Activity, and watches for problems to send
// to a webhook.
package monitor

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"log"
	"math"
	"os"
	"path/filepath"
	"sync"
	"time"

	"desktop-ultra/internal/sysmgr"
)

const (
	Step   = time.Minute
	keep   = 7 * 24 * time.Hour
	magic  = "DUH1"
	nVals  = 7
	recLen = 8 + nVals*4
)

// the values of a sample, in this order
var Metrics = [nVals]string{"cpu", "mem", "load", "netRx", "netTx", "diskRead", "diskWrite"}

type sample struct {
	t int64 // unix seconds
	v [nVals]float32
}

type History struct {
	mu      sync.Mutex
	path    string
	samples []sample
	prev    sysmgr.Counters
	prevAt  time.Time
	dirty   bool
}

func NewHistory(dataDir string) *History {
	h := &History{path: filepath.Join(dataDir, "history.dat")}
	if err := h.load(); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Printf("history: %v", err)
	}
	return h
}

// Run samples every minute and saves now and then, until ctx ends.
func (h *History) Run(ctx context.Context) {
	h.record(time.Now())
	tick := time.NewTicker(Step)
	defer tick.Stop()
	save := time.NewTicker(10 * time.Minute)
	defer save.Stop()
	for {
		select {
		case <-ctx.Done():
			h.Save()
			return
		case t := <-tick.C:
			h.record(t)
		case <-save.C:
			h.Save()
		}
	}
}

func (h *History) record(now time.Time) {
	c := sysmgr.ReadCounters()
	h.mu.Lock()
	defer h.mu.Unlock()
	prev, prevAt := h.prev, h.prevAt
	h.prev, h.prevAt = c, now
	secs := now.Sub(prevAt).Seconds()
	// the first reading, or one after a long pause, gives no rate
	if prevAt.IsZero() || secs <= 0 || secs > 3*Step.Seconds() {
		return
	}
	rate := func(a, b uint64) float32 {
		if b < a {
			return 0 // a counter that wrapped or was reset
		}
		return float32(float64(b-a) / secs)
	}
	var s sample
	s.t = now.Unix()
	if n := len(h.samples); n > 0 && h.samples[n-1].t >= s.t {
		return // the clock went back
	}
	if dt := c.CPUTotal - prev.CPUTotal; c.CPUTotal > prev.CPUTotal && c.CPUIdle >= prev.CPUIdle {
		s.v[0] = float32(math.Max(0, (float64(dt)-float64(c.CPUIdle-prev.CPUIdle))/float64(dt)*100))
	}
	s.v[1] = float32(c.MemUsed)
	s.v[2] = float32(c.Load1)
	s.v[3] = rate(prev.NetRx, c.NetRx)
	s.v[4] = rate(prev.NetTx, c.NetTx)
	s.v[5] = rate(prev.DiskRead, c.DiskRead)
	s.v[6] = rate(prev.DiskWrite, c.DiskWrite)
	h.samples = append(h.samples, s)
	h.trim(now)
	h.dirty = true
}

func (h *History) trim(now time.Time) {
	cut := now.Add(-keep).Unix()
	i := 0
	for i < len(h.samples) && h.samples[i].t < cut {
		i++
	}
	if i > 0 {
		h.samples = append(h.samples[:0:0], h.samples[i:]...)
	}
}

// Point is one bucket: the average and the peak of each metric.
type Point struct {
	T   int64          `json:"t"` // ms
	Avg [nVals]float32 `json:"avg"`
	Max [nVals]float32 `json:"max"`
}

type Range struct {
	From     int64    `json:"from"` // ms
	To       int64    `json:"to"`
	Step     int64    `json:"step"`
	Since    int64    `json:"since"` // the oldest sample, 0 when none
	Metrics  []string `json:"metrics"`
	MemTotal uint64   `json:"memTotal"`
	Points   []Point  `json:"points"`
}

var ranges = map[string][2]time.Duration{
	"1h":  {time.Hour, time.Minute},
	"24h": {24 * time.Hour, 5 * time.Minute},
	"7d":  {7 * 24 * time.Hour, 30 * time.Minute},
}

func (h *History) Query(name string, now time.Time) (*Range, bool) {
	r, ok := ranges[name]
	if !ok {
		return nil, false
	}
	span, step := r[0], int64(r[1]/time.Second)
	to := now.Unix()
	from := to - int64(span/time.Second)
	from -= from % step // whole buckets only
	out := &Range{From: from * 1000, To: to * 1000, Step: step * 1000, Metrics: Metrics[:], MemTotal: sysmgr.ReadCounters().MemTotal, Points: []Point{}}

	h.mu.Lock()
	defer h.mu.Unlock()
	if len(h.samples) > 0 {
		out.Since = h.samples[0].t * 1000
	}
	var cur *Point
	var sums [nVals]float64
	n := 0
	flush := func() {
		if cur == nil {
			return
		}
		for i := range sums {
			cur.Avg[i] = float32(sums[i] / float64(n))
		}
		out.Points = append(out.Points, *cur)
	}
	for _, s := range h.samples {
		if s.t < from {
			continue
		}
		b := s.t - s.t%step
		if cur == nil || cur.T != b*1000 {
			flush()
			cur, sums, n = &Point{T: b * 1000}, [nVals]float64{}, 0
		}
		for i, v := range s.v {
			sums[i] += float64(v)
			cur.Max[i] = max(cur.Max[i], v)
		}
		n++
	}
	flush()
	return out, true
}

func (h *History) Save() {
	h.mu.Lock()
	if !h.dirty {
		h.mu.Unlock()
		return
	}
	buf := make([]byte, 0, len(magic)+len(h.samples)*recLen)
	buf = append(buf, magic...)
	for _, s := range h.samples {
		buf = binary.LittleEndian.AppendUint64(buf, uint64(s.t))
		for _, v := range s.v {
			buf = binary.LittleEndian.AppendUint32(buf, math.Float32bits(v))
		}
	}
	h.dirty = false
	h.mu.Unlock()

	if err := os.MkdirAll(filepath.Dir(h.path), 0o700); err != nil {
		log.Printf("history: %v", err)
		return
	}
	tmp := h.path + ".tmp"
	if err := os.WriteFile(tmp, buf, 0o600); err != nil {
		log.Printf("history: %v", err)
		return
	}
	if err := os.Rename(tmp, h.path); err != nil {
		log.Printf("history: %v", err)
	}
}

func (h *History) load() error {
	f, err := os.Open(h.path)
	if err != nil {
		return err
	}
	defer f.Close()
	r := bufio.NewReader(f)
	head := make([]byte, len(magic))
	if _, err := io.ReadFull(r, head); err != nil || string(head) != magic {
		return errors.New("unknown file format, starting over")
	}
	rec := make([]byte, recLen)
	var last int64
	for {
		if _, err := io.ReadFull(r, rec); err != nil {
			break
		}
		var s sample
		s.t = int64(binary.LittleEndian.Uint64(rec))
		if s.t <= last {
			continue // the clock went back
		}
		last = s.t
		for i := range s.v {
			s.v[i] = math.Float32frombits(binary.LittleEndian.Uint32(rec[8+i*4:]))
		}
		h.samples = append(h.samples, s)
	}
	h.trim(time.Now())
	return nil
}

// Average is the mean of a metric over the last d, and how many samples it
// took.
func (h *History) Average(metric string, d time.Duration, now time.Time) (float64, int) {
	i := -1
	for k, m := range Metrics {
		if m == metric {
			i = k
		}
	}
	if i < 0 {
		return 0, 0
	}
	cut := now.Add(-d).Unix()
	h.mu.Lock()
	defer h.mu.Unlock()
	sum, n := 0.0, 0
	for k := len(h.samples) - 1; k >= 0 && h.samples[k].t > cut; k-- {
		sum += float64(h.samples[k].v[i])
		n++
	}
	if n == 0 {
		return 0, 0
	}
	return sum / float64(n), n
}
