package monitor

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Rule is one kind of alert. Threshold (a percentage, or °C) and Minutes only mean
// something for the kinds that have them.
type Rule struct {
	On        bool `json:"on"`
	Threshold int  `json:"threshold,omitempty"`
	Minutes   int  `json:"minutes,omitempty"`
}

type Rules struct {
	CPU        Rule `json:"cpu"`
	Memory     Rule `json:"memory"`
	Temp       Rule `json:"temp"`
	Disk       Rule `json:"disk"`
	Drives     Rule `json:"drives"`
	Pools      Rule `json:"pools"`
	Services   Rule `json:"services"`
	Tasks      Rule `json:"tasks"`
	Containers Rule `json:"containers"`
	Images     Rule `json:"images"`
	Security   Rule `json:"security"`
	Updates    Rule `json:"updates"`
	Reboot     Rule `json:"reboot"`
}

func DefaultRules() Rules {
	return Rules{
		CPU:        Rule{On: true, Threshold: 90, Minutes: 10},
		Memory:     Rule{On: true, Threshold: 90, Minutes: 10},
		Temp:       Rule{On: true, Threshold: 90, Minutes: 5},
		Disk:       Rule{On: true, Threshold: 90},
		Drives:     Rule{On: true},
		Pools:      Rule{On: true},
		Services:   Rule{On: true},
		Tasks:      Rule{On: true},
		Containers: Rule{On: true},
		Images:     Rule{On: false},
		Security:   Rule{On: true},
		Updates:    Rule{On: false},
		Reboot:     Rule{On: true},
	}
}

func (r Rules) Validate() error {
	for name, x := range map[string]Rule{"CPU": r.CPU, "memory": r.Memory, "temperature": r.Temp, "disk": r.Disk} {
		if x.Threshold < 50 || x.Threshold > 99 {
			return fmt.Errorf("%s: a threshold between 50 and 99", name)
		}
	}
	for name, x := range map[string]Rule{"CPU": r.CPU, "memory": r.Memory, "temperature": r.Temp} {
		if x.Minutes < 1 || x.Minutes > 120 {
			return fmt.Errorf("%s: between 1 and 120 minutes", name)
		}
	}
	return nil
}

// rule is the one an alert comes from, by the start of its ID.
func (r Rules) rule(id string) Rule {
	kind, _, _ := strings.Cut(id, ":")
	switch kind {
	case "cpu":
		return r.CPU
	case "memory":
		return r.Memory
	case "temp":
		return r.Temp
	case "disk":
		return r.Disk
	case "drive":
		return r.Drives
	case "pool":
		return r.Pools
	case "service":
		return r.Services
	case "task":
		return r.Tasks
	case "container":
		return r.Containers
	case "image":
		return r.Images
	case "updates":
		switch id {
		case "updates:security":
			return r.Security
		case "updates:reboot":
			return r.Reboot
		}
		return r.Updates
	}
	return Rule{On: true}
}

// File is the alert settings, beside Desktop Ultra's own. It holds the
// webhook's secret address, so only root reads it.
type File struct {
	Webhook Webhook `json:"webhook"`
	Rules   Rules   `json:"rules"`
}

func FilePath(configPath string) string {
	return filepath.Join(filepath.Dir(configPath), "alerts.json")
}

func LoadFile(path string) (File, error) {
	f := File{Rules: DefaultRules()}
	b, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return f, nil
	}
	if err != nil {
		return f, err
	}
	if err := json.Unmarshal(b, &f); err != nil {
		return File{Rules: DefaultRules()}, fmt.Errorf("%s: %w", path, err)
	}
	if f.Rules.Validate() != nil {
		f.Rules = DefaultRules()
	}
	return f, nil
}

func SaveFile(path string, f File) error {
	if f.Webhook.URL != "" {
		if err := f.Webhook.Validate(); err != nil {
			return err
		}
	}
	if err := f.Rules.Validate(); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(f, "", "  ")
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, append(b, '\n'), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
