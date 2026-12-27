package monitor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Webhook is where alerts are sent. Its URL is a secret.
type Webhook struct {
	URL      string `json:"url"`
	Format   string `json:"format"` // json, slack, discord, ntfy
	Resolved bool   `json:"resolved,omitempty"`
	// json only: the body to send ("" for the default one), and headers to
	// add, one "Name: value" per line. Both may hold tokens.
	Template string `json:"template,omitempty"`
	Headers  string `json:"headers,omitempty"`
	// the language messages are written in: that of whoever set it up
	Lang string `json:"lang,omitempty"`
}

var Formats = []string{"json", "slack", "discord", "ntfy"}

func (w Webhook) Validate() error {
	u, err := url.Parse(w.URL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || len(w.URL) > 2048 {
		return errors.New("webhook: an http:// or https:// address")
	}
	known := false
	for _, f := range Formats {
		known = known || w.Format == f
	}
	if !known {
		return errors.New("webhook: unknown format")
	}
	if !knownLang(w.Lang) {
		return errors.New("webhook: unknown language")
	}
	if len(w.Template) > 16<<10 || len(w.Headers) > 4<<10 {
		return errors.New("webhook: the message or the headers are too long")
	}
	if _, err := parseHeaders(w.Headers); err != nil {
		return err
	}
	if w.Template != "" {
		if _, err := render(w.Template, TestMessage("server", "https://server.example", w.Lang)); err != nil {
			return err
		}
	}
	return nil
}

// Host is what the app shows of a webhook: its address is a secret.
func (w Webhook) Host() string {
	if u, err := url.Parse(w.URL); err == nil {
		return u.Host
	}
	return ""
}

// Message is one delivery: a single alert, or several found at once.
type Message struct {
	Host     string  `json:"host"`
	Title    string  `json:"title"`
	Text     string  `json:"text"`
	Critical bool    `json:"critical"`
	Resolved bool    `json:"resolved"`
	Alerts   []Alert `json:"alerts"`
	Link     string  `json:"url,omitempty"`
	Time     int64   `json:"time"`
	Test     bool    `json:"test,omitempty"`
}

const sendTimeout = 10 * time.Second

var client = &http.Client{Timeout: sendTimeout, CheckRedirect: func(req *http.Request, via []*http.Request) error {
	// most redirects turn the POST into a GET: answered, but without the alert
	if req.Method != http.MethodPost {
		return movedError(req.URL.Host)
	}
	if len(via) >= 5 {
		return errors.New("too many redirects")
	}
	return nil
}}

type movedError string

func (e movedError) Error() string { return "moved to " + string(e) + ": use its new address" }

func Send(ctx context.Context, w Webhook, m Message) error {
	if m.Time == 0 {
		m.Time = time.Now().Unix()
	}
	var body []byte
	ctype := "application/json"
	header, err := parseHeaders(w.Headers)
	if err != nil {
		return err
	}
	text := m.Text
	switch w.Format {
	case "slack":
		if m.Link != "" {
			text += fmt.Sprintf("\n<%s|%s>", m.Link, say(w.Lang, "msg.open", "Open Desktop Ultra", nil))
		}
		body, _ = json.Marshal(map[string]string{"text": "*" + m.Title + "*\n" + text})
	case "discord":
		if m.Link != "" {
			text += "\n" + m.Link
		}
		msg := "**" + m.Title + "**\n" + text
		if len(msg) > 1900 {
			msg = strings.ToValidUTF8(msg[:1900], "") + "…"
		}
		body, _ = json.Marshal(map[string]string{"content": msg})
	case "ntfy":
		ctype = "text/plain; charset=utf-8"
		body = []byte(text)
		header.Set("Title", m.Title)
		switch {
		case m.Critical:
			header.Set("Priority", "high")
		case m.Resolved:
			header.Set("Priority", "low")
		}
		if m.Link != "" {
			header.Set("Click", m.Link)
		}
	default:
		if m.Alerts == nil {
			m.Alerts = []Alert{}
		}
		if w.Template != "" {
			if body, err = render(w.Template, m); err != nil {
				return err
			}
		} else {
			body, _ = json.Marshal(m)
		}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.URL, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header = header
	if req.Header.Get("Content-Type") == "" {
		req.Header.Set("Content-Type", ctype)
	}
	req.Header.Set("User-Agent", "Desktop Ultra")
	res, err := client.Do(req)
	if err != nil {
		var ue *url.Error
		if errors.As(err, &ue) {
			if ue.Timeout() {
				return fmt.Errorf("the webhook at %s didn't answer within %d seconds: can this server reach the Internet?", req.URL.Host, int(sendTimeout.Seconds()))
			}
			err = ue.Err
		}
		var moved movedError
		if errors.As(err, &moved) {
			return fmt.Errorf("the webhook at %s %w", req.URL.Host, moved)
		}
		return fmt.Errorf("the webhook at %s can't be reached: %v", req.URL.Host, err)
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		b, _ := io.ReadAll(io.LimitReader(res.Body, 2048))
		return fmt.Errorf("the webhook at %s answered %s%s", req.URL.Host, res.Status, answerText(b))
	}
	io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
	return nil
}

// TestMessage is sent by Send Test in Settings.
func TestMessage(host, link, lang string) Message {
	args := map[string]any{"host": host}
	return Message{
		Host:  host,
		Title: say(lang, "msg.testTitle", "Desktop Ultra on "+host, args),
		Text:  say(lang, "msg.testText", "This is a test: alerts about "+host+" will arrive here.", args),
		Link:  link,
		Test:  true,
	}
}

// answerText is what a service says about a refusal: the message of a JSON
// error (Slack, Discord, ntfy), or the start of a plain text one.
func answerText(b []byte) string {
	var j struct {
		Message string `json:"message"`
		Error   string `json:"error"`
	}
	msg := ""
	if json.Unmarshal(b, &j) == nil {
		msg = j.Message
		if msg == "" {
			msg = j.Error
		}
	} else if t := strings.TrimSpace(string(b)); !strings.HasPrefix(t, "<") {
		msg = t
	}
	if len(msg) > 200 {
		msg = strings.ToValidUTF8(msg[:200], "") + "…"
	}
	if msg == "" {
		return ""
	}
	return ": " + msg
}
