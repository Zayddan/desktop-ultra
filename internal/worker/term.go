package worker

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strconv"
	"sync"
	"time"

	"github.com/gorilla/websocket"
)

// Terminal protocol over WebSocket:
//   - binary frames, both ways: raw terminal bytes
//   - text frames, client → server: JSON control, {"type":"resize","cols":N,"rows":N}

var upgrader = websocket.Upgrader{
	ReadBufferSize:  32 << 10,
	WriteBufferSize: 32 << 10,
	// The daemon checks Origin before proxying; the worker socket is only
	// reachable by the daemon.
	CheckOrigin: func(*http.Request) bool { return true },
}

// ptySession is the platform-specific part (see term_unix.go).
type ptySession interface {
	io.ReadWriter
	Resize(cols, rows uint16) error
	Close() error // hang up and reap the shell
}

type terminals struct {
	mu  sync.Mutex
	set map[ptySession]struct{}
}

func newTerminals() *terminals { return &terminals{set: map[ptySession]struct{}{}} }

func (t *terminals) add(p ptySession) {
	t.mu.Lock()
	t.set[p] = struct{}{}
	t.mu.Unlock()
}

func (t *terminals) remove(p ptySession) {
	t.mu.Lock()
	delete(t.set, p)
	t.mu.Unlock()
}

func (t *terminals) closeAll() {
	t.mu.Lock()
	defer t.mu.Unlock()
	for p := range t.set {
		p.Close()
		delete(t.set, p)
	}
}

func (h *handler) term(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	cols := parseDim(q.Get("cols"), 80)
	rows := parseDim(q.Get("rows"), 24)
	dir := h.env.Home
	if c := q.Get("cwd"); c != "" {
		if st, err := os.Stat(c); err == nil && st.IsDir() {
			dir = c
		}
	}

	conn, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return // Upgrade already replied
	}
	defer conn.Close()

	p, err := startPTY(h.env, dir, cols, rows)
	if err != nil {
		conn.WriteMessage(websocket.BinaryMessage, []byte("\r\n\x1b[31mCould not start the shell: "+err.Error()+"\x1b[0m\r\n"))
		return
	}
	h.terms.add(p)
	defer func() {
		h.terms.remove(p)
		p.Close()
	}()

	var wmu sync.Mutex // gorilla allows one concurrent writer
	write := func(mt int, data []byte) error {
		wmu.Lock()
		defer wmu.Unlock()
		conn.SetWriteDeadline(time.Now().Add(30 * time.Second))
		return conn.WriteMessage(mt, data)
	}

	// PTY → browser
	outDone := make(chan struct{})
	go func() {
		defer close(outDone)
		buf := make([]byte, 32<<10)
		for {
			n, err := p.Read(buf)
			if n > 0 {
				if write(websocket.BinaryMessage, buf[:n]) != nil {
					return
				}
			}
			if err != nil {
				write(websocket.CloseMessage, websocket.FormatCloseMessage(websocket.CloseNormalClosure, "exit"))
				conn.Close() // unblocks the reader below
				return
			}
		}
	}()

	conn.SetReadDeadline(time.Now().Add(90 * time.Second))
	conn.SetPongHandler(func(string) error {
		conn.SetReadDeadline(time.Now().Add(90 * time.Second))
		return nil
	})
	go func() {
		t := time.NewTicker(30 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-outDone:
				return
			case <-t.C:
				if write(websocket.PingMessage, nil) != nil {
					return
				}
			}
		}
	}()

	// browser → PTY
	for {
		mt, data, err := conn.ReadMessage()
		if err != nil {
			break
		}
		conn.SetReadDeadline(time.Now().Add(90 * time.Second))
		switch mt {
		case websocket.BinaryMessage:
			if _, err := p.Write(data); err != nil {
				return
			}
		case websocket.TextMessage:
			var msg struct {
				Type       string
				Cols, Rows int
			}
			if json.Unmarshal(data, &msg) == nil && msg.Type == "resize" {
				p.Resize(clampDim(msg.Cols), clampDim(msg.Rows))
			}
		}
	}
}

func parseDim(s string, def uint16) uint16 {
	n, err := strconv.Atoi(s)
	if err != nil {
		return def
	}
	return clampDim(n)
}

func clampDim(n int) uint16 {
	return uint16(max(2, min(n, 1000)))
}
