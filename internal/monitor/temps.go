package monitor

import (
	"fmt"
	"time"

	"desktop-ultra/internal/sysmgr"
)

// heatWatch remembers since when each chip has been too hot.
type heatWatch map[string]time.Time

// alerts: a chip stayed at the rule's threshold for its minutes. Once hot, it
// has to cool 5 °C below, so that a value hovering around the threshold
// doesn't send the alert again and again.
func (h heatWatch) alerts(t sysmgr.Temps, r Rule, now time.Time) []Alert {
	var out []Alert
	seen := map[string]bool{}
	chip := func(id, code, name, label string, temp float64) {
		seen[id] = true
		since, hot := h[id]
		limit := float64(r.Threshold)
		if hot {
			limit -= 5
		}
		if temp < limit {
			delete(h, id)
			return
		}
		if !hot {
			since = now
			h[id] = now
		}
		if now.Sub(since) < time.Duration(r.Minutes)*time.Minute {
			return
		}
		out = append(out, Alert{
			ID:       id,
			Text:     fmt.Sprintf("%s is too hot: %d °C", label, int(temp)),
			App:      "activity",
			Critical: temp >= 95,
			Code:     code,
			Args:     map[string]any{"name": name, "temp": int(temp)},
		})
	}
	if t.CPU != nil {
		chip("temp:cpu", "cpu_hot", "", "The processor", *t.CPU)
	}
	for i, g := range t.GPUs {
		chip(fmt.Sprintf("temp:gpu%d", i), "gpu_hot", g.Name, "The graphics card ("+g.Name+")", g.Temp)
	}
	// a graphics card that went to sleep isn't hot any more
	for id := range h {
		if !seen[id] {
			delete(h, id)
		}
	}
	return out
}
