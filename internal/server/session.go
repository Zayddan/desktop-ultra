package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"slices"
	"sync"
	"time"

	"desktop-ultra/internal/spawn"
	"desktop-ultra/internal/sysuser"
)

type session struct {
	id      string
	user    *sysuser.Info
	worker  spawn.Worker
	created time.Time
	checked time.Time // last time the account was checked again (reaper only)
	ended   context.Context
	end     context.CancelFunc

	mu       sync.Mutex
	lastSeen time.Time
}

func (s *session) touch() {
	s.mu.Lock()
	s.lastSeen = time.Now()
	s.mu.Unlock()
}

func (s *session) idleSince() time.Duration {
	s.mu.Lock()
	defer s.mu.Unlock()
	return time.Since(s.lastSeen)
}

// serve hands a request to the worker. It is cut when the session ends: the
// worker may live on (see parked), and an open WebSocket with it.
func (s *session) serve(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	defer context.AfterFunc(s.ended, cancel)()
	s.worker.ServeHTTP(w, r.WithContext(ctx))
}

// parked is the worker of an expired sign-in that still has terminals: their
// commands go on, and the account's next sign-in gets them back.
type parked struct {
	user    *sysuser.Info
	worker  spawn.Worker
	checked time.Time
}

type sessions struct {
	mu     sync.Mutex
	byID   map[string]*session
	parked []*parked
	idle   time.Duration
	// stillAllowed checks again that the account may sign in (it may have
	// been disabled or deleted since); nil: never checked
	stillAllowed func(*sysuser.Info) error
}

// A session ends after maxAge even when in use, and its account is checked
// again every recheck.
const (
	maxAge  = 24 * time.Hour
	recheck = 5 * time.Minute
)

func newSessions(idle time.Duration) *sessions {
	s := &sessions{byID: map[string]*session{}, idle: idle}
	go s.reap()
	return s
}

func (s *sessions) add(u *sysuser.Info, w spawn.Worker) *session {
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		panic(err)
	}
	now := time.Now()
	ended, end := context.WithCancel(context.Background())
	sess := &session{ended: ended, end: end, id: base64.RawURLEncoding.EncodeToString(b[:]), user: u, worker: w, created: now, checked: now, lastSeen: now}
	s.mu.Lock()
	s.byID[sess.id] = sess
	s.mu.Unlock()
	go func() {
		<-w.Done()
		s.remove(sess.id)
	}()
	return sess
}

func (s *sessions) get(id string) *session {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.byID[id]
}

func (s *sessions) remove(id string) {
	s.mu.Lock()
	sess := s.byID[id]
	delete(s.byID, id)
	s.mu.Unlock()
	if sess != nil {
		sess.end()
		sess.worker.Stop()
	}
}

// expire ends a sign-in, but not the commands left running in its terminals.
func (s *sessions) expire(id string) {
	s.mu.Lock()
	sess := s.byID[id]
	delete(s.byID, id)
	s.mu.Unlock()
	if sess == nil {
		return
	}
	sess.end()
	n, err := park(sess.worker)
	if err != nil || n == 0 {
		sess.worker.Stop()
		return
	}
	log.Printf("session of %s expired: %d terminals kept", sess.user.Name, n)
	p := &parked{user: sess.user, worker: sess.worker, checked: time.Now()}
	s.mu.Lock()
	s.parked = append(s.parked, p)
	s.mu.Unlock()
	go func() {
		<-p.worker.Done()
		s.unpark(p)
	}()
}

// unpark reports whether p was still there.
func (s *sessions) unpark(p *parked) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	i := slices.Index(s.parked, p)
	if i < 0 {
		return false
	}
	s.parked = slices.Delete(s.parked, i, i+1)
	return true
}

// takeParked gives the last worker kept for u, nil when there is none. One
// started with other groups doesn't have the account's rights of today.
func (s *sessions) takeParked(u *sysuser.Info) spawn.Worker {
	s.mu.Lock()
	list := slices.Clone(s.parked)
	s.mu.Unlock()
	for _, p := range slices.Backward(list) {
		if !sameAccount(p.user, u) {
			continue
		}
		if n, err := park(p.worker); err != nil || n == 0 {
			continue
		}
		if s.unpark(p) {
			return p.worker
		}
	}
	return nil
}

func sameAccount(a, b *sysuser.Info) bool {
	return a.Name == b.Name && a.UID == b.UID && a.GID == b.GID && a.Home == b.Home && a.Shell == b.Shell &&
		slices.Equal(slices.Sorted(slices.Values(a.Groups)), slices.Sorted(slices.Values(b.Groups)))
}

// park locks what the user had unlocked in the worker, and counts its
// terminals.
func park(w spawn.Worker) (int, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	r, err := http.NewRequestWithContext(ctx, "POST", "http://worker/internal/park", nil)
	if err != nil {
		return 0, err
	}
	a := &answer{header: http.Header{}, code: http.StatusOK}
	w.ServeHTTP(a, r)
	if a.code != http.StatusOK {
		return 0, errors.New("the worker doesn't answer")
	}
	var out struct{ Shells int }
	err = json.Unmarshal(a.body.Bytes(), &out)
	return out.Shells, err
}

type answer struct {
	header http.Header
	code   int
	body   bytes.Buffer
}

func (a *answer) Header() http.Header         { return a.header }
func (a *answer) WriteHeader(code int)        { a.code = code }
func (a *answer) Write(b []byte) (int, error) { return a.body.Write(b) }

func (s *sessions) closeAll() {
	s.mu.Lock()
	all := s.byID
	s.byID = map[string]*session{}
	kept := s.parked
	s.parked = nil
	s.mu.Unlock()
	for _, sess := range all {
		sess.end()
		sess.worker.Stop()
	}
	for _, p := range kept {
		p.worker.Stop()
	}
}

func (s *sessions) reap() {
	for range time.Tick(time.Minute) {
		s.sweep(time.Now())
	}
}

func (s *sessions) sweep(now time.Time) {
	s.mu.Lock()
	var expired []string
	var toCheck []*session
	for id, sess := range s.byID {
		switch {
		case sess.idleSince() > s.idle:
			expired = append(expired, id)
		case now.Sub(sess.created) > maxAge:
			log.Printf("session of %s ended: older than %v", sess.user.Name, maxAge)
			expired = append(expired, id)
		case s.stillAllowed != nil && now.Sub(sess.checked) > recheck:
			sess.checked = now
			toCheck = append(toCheck, sess)
		}
	}
	check := s.stillAllowed
	kept := slices.Clone(s.parked)
	s.mu.Unlock()
	for _, id := range expired {
		s.expire(id)
	}
	// outside the lock: PAM can be slow
	for _, sess := range toCheck {
		if err := check(sess.user); err != nil {
			log.Printf("session of %s ended: the account can no longer sign in (%v)", sess.user.Name, err)
			s.remove(sess.id)
		}
	}
	for _, p := range kept {
		if check != nil && now.Sub(p.checked) > recheck {
			p.checked = now
			if err := check(p.user); err != nil {
				log.Printf("terminals of %s ended: the account can no longer sign in (%v)", p.user.Name, err)
				if s.unpark(p) {
					p.worker.Stop()
				}
				continue
			}
		}
		if n, err := park(p.worker); err == nil && n == 0 && s.unpark(p) {
			p.worker.Stop()
		}
	}
}

func (s *sessions) setCheck(f func(*sysuser.Info) error) {
	s.mu.Lock()
	s.stillAllowed = f
	s.mu.Unlock()
}
