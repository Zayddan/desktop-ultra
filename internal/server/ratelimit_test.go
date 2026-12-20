package server

import "testing"

func TestLimiterReset(t *testing.T) {
	l := &limiter{recs: map[string]*failRecord{}}
	for i := 0; i < maxFails; i++ {
		l.fail("10.0.0.1", "alice")
		l.fail("10.0.0.2", "bob")
	}
	if l.blocked("10.0.0.9", "alice") == 0 || l.blocked("10.0.0.1", "carol") == 0 {
		t.Fatal("alice and her attacker's address should be blocked")
	}

	if n := l.reset("alice"); n != 1 {
		t.Fatalf("reset alice = %d, want 1", n)
	}
	if l.blocked("10.0.0.9", "alice") != 0 {
		t.Fatal("alice is still blocked")
	}
	if l.blocked("10.0.0.1", "carol") == 0 || l.blocked("10.0.0.9", "bob") == 0 {
		t.Fatal("unlocking alice must not lift other blocks")
	}
	if n := l.reset("alice"); n != 0 {
		t.Fatalf("second reset alice = %d, want 0", n)
	}

	if n := l.reset(""); n != 3 {
		t.Fatalf("reset all = %d, want 3", n)
	}
	if l.blocked("10.0.0.2", "bob") != 0 {
		t.Fatal("bob is still blocked after a full reset")
	}
}
