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
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Webhook is where alerts are sent, kept beside the settings file. It holds
// a secret (the URL), so only root reads it.
type Webhook struct {
	URL      string `json:"url"`
	Format   string `json:"format"` // json, slack, discord, ntfy
	Resolved bool   `json:"resolved,omitempty"`
}

var Formats = []string{"json", "slack", "discord", "ntfy"}

func WebhookPath(configPath string) string {
	return filepath.Join(filepath.Dir(configPath), "alerts.json")
}

func LoadWebhook(path string) (Webhook, error) {
	var w Webhook
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return w, nil
	}
	if err != nil {
		return w, err
	}
	return w, json.Unmarshal(b, &w)
}

func (w Webhook) Validate() error {
	u, err := url.Parse(w.URL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" || len(w.URL) > 2048 {
		return errors.New("webhook: an http:// or https:// address")
	}
	for _, f := range Formats {
		if w.Format == f {
			return nil
		}
	}
	return errors.New("webhook: unknown format")
}

// SaveWebhook writes the webhook, or removes it when w.URL is empty.
func SaveWebhook(path string, w Webhook) error {
	if w.URL == "" {
		if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return nil
	}
	if err := w.Validate(); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(w, "", "  ")
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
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
}

var client = &http.Client{Timeout: 15 * time.Second}

func Send(ctx context.Context, w Webhook, m Message) error {
	if m.Time == 0 {
		m.Time = time.Now().Unix()
	}
	var body []byte
	ctype := "application/json"
	header := http.Header{}
	text := m.Text
	switch w.Format {
	case "slack":
		if m.Link != "" {
			text += fmt.Sprintf("\n<%s|Open Desktop Ultra>", m.Link)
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
		body, _ = json.Marshal(m)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, w.URL, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header = header
	req.Header.Set("Content-Type", ctype)
	req.Header.Set("User-Agent", "Desktop Ultra")
	res, err := client.Do(req)
	if err != nil {
		var ue *url.Error
		if errors.As(err, &ue) {
			err = ue.Err
		}
		return fmt.Errorf("the webhook can't be reached: %v", err)
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		b, _ := io.ReadAll(io.LimitReader(res.Body, 300))
		msg := strings.TrimSpace(string(b))
		if msg != "" {
			msg = ": " + msg
		}
		return fmt.Errorf("the webhook answered %s%s", res.Status, msg)
	}
	io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
	return nil
}

// TestMessage is sent by Send Test in Settings.
func TestMessage(host, link string) Message {
	return Message{
		Host:  host,
		Title: "Desktop Ultra on " + host,
		Text:  "This is a test: alerts about " + host + " will arrive here.",
		Link:  link,
	}
}
