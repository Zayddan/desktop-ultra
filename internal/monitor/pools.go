package monitor

import (
	"context"
	"log"
	"sync"
	"time"

	"desktop-ultra/internal/sysmgr"
)

const (
	poolsEvery = time.Minute
	// ... and at most, while Disks is open
	poolsFresh = 5 * time.Second
)

// PoolWatcher keeps the state of the RAID arrays and pools. It reads them
// apart from the other alerts: ZFS can hang for good on a lost pool.
type PoolWatcher struct {
	kick chan struct{}

	mu    sync.Mutex
	pools []sysmgr.Pool
	at    time.Time
}

func NewPoolWatcher() *PoolWatcher {
	return &PoolWatcher{kick: make(chan struct{}, 1), pools: []sysmgr.Pool{}}
}

func (p *PoolWatcher) Current() []sysmgr.Pool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.pools
}

// ready: they were read at least once.
func (p *PoolWatcher) ready() bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return !p.at.IsZero()
}

// Refresh reads them again soon.
func (p *PoolWatcher) Refresh() {
	p.mu.Lock()
	stale := time.Since(p.at) > poolsFresh
	p.mu.Unlock()
	if stale {
		select {
		case p.kick <- struct{}{}:
		default:
		}
	}
}

func (p *PoolWatcher) Run(ctx context.Context) {
	tick := time.NewTicker(poolsEvery)
	defer tick.Stop()
	last := ""
	for {
		list, err := sysmgr.Pools(ctx, p.Current())
		msg := ""
		if err != nil {
			msg = err.Error()
		}
		if msg != "" && msg != last && ctx.Err() == nil {
			log.Printf("pools: %v", err)
		}
		last = msg
		p.mu.Lock()
		p.pools, p.at = list, time.Now()
		p.mu.Unlock()
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		case <-p.kick:
		}
	}
}

func poolAlerts(list []sysmgr.Pool) []Alert {
	var out []Alert
	for _, p := range list {
		a := Alert{App: "disks", Args: map[string]any{"name": p.Name}}
		switch p.State {
		case sysmgr.PoolFailed:
			a.Text, a.Code, a.Critical = "“"+p.Name+"” lost too many drives: its data can't be read", "pool_failed", true
		case sysmgr.PoolDegraded:
			a.Text, a.Code, a.Critical = "“"+p.Name+"” lost a drive: replace it before another one fails", "pool_degraded", true
			if p.Action == "rebuild" {
				a.Text, a.Code = "“"+p.Name+"” is rebuilding onto a new drive", "pool_rebuilding"
			}
		case sysmgr.PoolErrors:
			a.Text, a.Code = "“"+p.Name+"” has errors on its drives", "pool_errors"
		default:
			continue
		}
		// the state is in the ID: getting worse is a new alert
		a.ID = "pool:" + p.State + ":" + p.Kind + ":" + p.Name
		out = append(out, a)
	}
	return out
}
