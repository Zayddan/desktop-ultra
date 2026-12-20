package server

import (
	"crypto/rand"
	"encoding/base64"
	"log"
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

type sessions struct {
	mu   sync.Mutex
	byID map[string]*session
	idle time.Duration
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
	sess := &session{id: base64.RawURLEncoding.EncodeToString(b[:]), user: u, worker: w, created: now, checked: now, lastSeen: now}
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
		sess.worker.Stop()
	}
}

func (s *sessions) closeAll() {
	s.mu.Lock()
	all := s.byID
	s.byID = map[string]*session{}
	s.mu.Unlock()
	for _, sess := range all {
		sess.worker.Stop()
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
	s.mu.Unlock()
	for _, id := range expired {
		s.remove(id)
	}
	// outside the lock: PAM can be slow
	for _, sess := range toCheck {
		if err := check(sess.user); err != nil {
			log.Printf("session of %s ended: the account can no longer sign in (%v)", sess.user.Name, err)
			s.remove(sess.id)
		}
	}
}

func (s *sessions) setCheck(f func(*sysuser.Info) error) {
	s.mu.Lock()
	s.stillAllowed = f
	s.mu.Unlock()
}
