package sysmgr

// Usage is what takes space in a folder: each item in it with everything
// under it, the biggest first.
type Usage struct {
	Path  string      `json:"path"`
	Size  int64       `json:"size"`
	Items []UsageItem `json:"items"`
	// what's left once the biggest items are listed
	Others     int   `json:"others"`
	OthersSize int64 `json:"othersSize"`
	Unreadable int   `json:"unreadable"` // folders that couldn't be read
	Partial    bool  `json:"partial"`    // stopped before the end
}

type UsageItem struct {
	Name  string `json:"name"`
	Path  string `json:"path"`
	Dir   bool   `json:"dir"`
	Size  int64  `json:"size"`
	Files int    `json:"files"`
	// another filesystem mounted here: not counted
	Mount bool `json:"mount,omitempty"`
}

const maxUsageItems = 100
