package server

import (
	"sync"
	"time"
)

// limiter blocks brute force: after maxFails failures within window for an
// IP or a username, further attempts are refused for lockout.
const (
	maxFails = 5
	window   = 5 * time.Minute
	lockout  = 5 * time.Minute
)

type failRecord struct {
	count  int
	first  time.Time
	locked time.Time
}

type limiter struct {
	mu   sync.Mutex
	recs map[string]*failRecord
}

func newLimiter() *limiter {
	l := &limiter{recs: map[string]*failRecord{}}
	go func() {
		for range time.Tick(time.Minute) {
			l.mu.Lock()
			for k, r := range l.recs {
				if time.Since(r.first) > window && time.Now().After(r.locked) {
					delete(l.recs, k)
				}
			}
			l.mu.Unlock()
		}
	}()
	return l
}

func keys(ip, user string) []string { return []string{"ip:" + ip, "user:" + user} }

func (l *limiter) blocked(ip, user string) time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	var wait time.Duration
	for _, k := range keys(ip, user) {
		if r := l.recs[k]; r != nil {
			if d := time.Until(r.locked); d > wait {
				wait = d
			}
		}
	}
	return wait
}

func (l *limiter) fail(ip, user string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	for _, k := range keys(ip, user) {
		r := l.recs[k]
		if r == nil || now.Sub(r.first) > window {
			r = &failRecord{first: now}
			l.recs[k] = r
		}
		r.count++
		if r.count >= maxFails {
			r.locked = now.Add(lockout)
			r.count = 0
			r.first = now
		}
	}
}

// reset forgets the failures of one user, or every record when user is "",
// and reports how many were removed.
func (l *limiter) reset(user string) int {
	l.mu.Lock()
	defer l.mu.Unlock()
	if user != "" {
		if _, ok := l.recs["user:"+user]; !ok {
			return 0
		}
		delete(l.recs, "user:"+user)
		return 1
	}
	n := len(l.recs)
	l.recs = map[string]*failRecord{}
	return n
}

func (l *limiter) success(ip, user string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	delete(l.recs, "user:"+user)
}
