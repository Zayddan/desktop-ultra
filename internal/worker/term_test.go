package worker

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

type fakePTY struct {
	out    *io.PipeReader
	outW   *io.PipeWriter
	mu     sync.Mutex
	in     strings.Builder
	once   sync.Once
	closed chan struct{}
	root   bool
	busy   bool
}

func newFakePTY() *fakePTY {
	r, w := io.Pipe()
	return &fakePTY{out: r, outW: w, closed: make(chan struct{})}
}

func (f *fakePTY) Read(b []byte) (int, error) { return f.out.Read(b) }
func (f *fakePTY) Write(b []byte) (int, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.in.Write(b)
}
func (f *fakePTY) Resize(uint16, uint16) error { return nil }
func (f *fakePTY) Dir() string                 { return "" }
func (f *fakePTY) Root() bool                  { return f.root }
func (f *fakePTY) Busy() bool                  { return f.busy }
func (f *fakePTY) Close() error {
	f.once.Do(func() { f.outW.Close(); close(f.closed) })
	return nil
}
func (f *fakePTY) typed() string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.in.String()
}

func TestAppendCapped(t *testing.T) {
	b := appendCapped(nil, []byte("one\ntwo\nthree\n"), 100)
	if string(b) != "one\ntwo\nthree\n" {
		t.Fatalf("got %q", b)
	}
	b = appendCapped(b, []byte("four\n"), 12)
	if string(b) != "three\nfour\n" {
		t.Fatalf("cut at a line start: got %q", b)
	}
}

// A shell keeps running when its connection drops; connecting again with its
// key replays its output and takes it over.
func TestTerminalReattach(t *testing.T) {
	h := &handler{terms: newTerminals()}
	fake := newFakePTY()
	h.terms.start("key-123456", fake)
	srv := httptest.NewServer(http.HandlerFunc(h.term))
	defer srv.Close()
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + "?key=key-123456"

	dial := func() *websocket.Conn {
		c, _, err := websocket.DefaultDialer.Dial(url, nil)
		if err != nil {
			t.Fatal(err)
		}
		return c
	}
	read := func(c *websocket.Conn, want string) {
		t.Helper()
		got := ""
		c.SetReadDeadline(time.Now().Add(3 * time.Second))
		for !strings.Contains(got, want) {
			mt, data, err := c.ReadMessage()
			if err != nil {
				t.Fatalf("waiting for %q, got %q: %v", want, got, err)
			}
			if mt == websocket.BinaryMessage {
				got += string(data)
			}
		}
	}

	a := dial()
	fake.outW.Write([]byte("hello\n"))
	read(a, "hello")
	a.WriteMessage(websocket.BinaryMessage, []byte("ls\r"))
	a.Close()

	fake.outW.Write([]byte("while away\n"))
	b := dial()
	read(b, "hello\nwhile away")
	if !strings.Contains(fake.typed(), "ls\r") {
		t.Fatalf("input lost: %q", fake.typed())
	}

	c := dial()
	read(c, "while away")
	b.SetReadDeadline(time.Now().Add(3 * time.Second))
	for {
		if _, _, err := b.ReadMessage(); err != nil {
			if ce, ok := err.(*websocket.CloseError); !ok || ce.Text != "elsewhere" {
				t.Fatalf("first connection should be told it moved: %v", err)
			}
			break
		}
	}

	c.WriteMessage(websocket.TextMessage, []byte(`{"type":"close"}`))
	select {
	case <-fake.closed:
	case <-time.After(3 * time.Second):
		t.Fatal("closing the window should end the shell")
	}
	if h.terms.get("key-123456") != nil {
		t.Fatal("ended shell still listed")
	}
}

func TestTerminalDetachedReaped(t *testing.T) {
	h := &handler{terms: newTerminals()}
	fake := newFakePTY()
	s := h.terms.start("old-123456", fake)
	h.terms.sweep(s.detached.Add(termDetachedTTL - time.Minute))
	if h.terms.get("old-123456") == nil {
		t.Fatal("reaped too early")
	}
	h.terms.sweep(s.detached.Add(termDetachedTTL + time.Minute))
	if h.terms.get("old-123456") != nil {
		t.Fatal("not reaped")
	}
	<-fake.closed
}

func TestTerminalRootReapedSoon(t *testing.T) {
	h := &handler{terms: newTerminals()}
	user, root := newFakePTY(), newFakePTY()
	root.root = true
	a := h.terms.start("user-123456", user)
	h.terms.start("root-123456", root)
	h.terms.sweep(a.detached.Add(termRootGrace + time.Minute))
	if h.terms.get("root-123456") != nil {
		t.Fatal("a root shell left alone should end soon")
	}
	if h.terms.get("user-123456") == nil {
		t.Fatal("a user shell should wait")
	}
	<-root.closed
}

func TestTerminalRunningCommandKept(t *testing.T) {
	h := &handler{terms: newTerminals()}
	user, root := newFakePTY(), newFakePTY()
	user.busy, root.busy, root.root = true, true, true
	s := h.terms.start("user-123456", user)
	h.terms.start("root-123456", root)
	late := s.detached.Add(3 * termDetachedTTL)
	h.terms.sweep(late)
	if h.terms.count() != 2 {
		t.Fatal("a running command was cut")
	}
	user.busy, root.busy = false, false
	h.terms.sweep(late)
	if h.terms.count() != 0 {
		t.Fatal("kept after the command ended")
	}
}
