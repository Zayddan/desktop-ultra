package apps

import (
	"encoding/json"
	"os"
	"path/filepath"
)

// Revocation withdraws an app from every server: listed in the catalog's
// "revoked", it is disabled where it is already installed, and can't be
// installed again. No versions means all of them.
type Revocation struct {
	ID       string   `json:"id"`
	Versions []string `json:"versions,omitempty"`
	Reason   string   `json:"reason"`
}

func (r Revocation) Matches(id, version string) bool {
	if r.ID != id {
		return false
	}
	if len(r.Versions) == 0 {
		return true
	}
	for _, v := range r.Versions {
		if v == version {
			return true
		}
	}
	return false
}

func FindRevocation(list []Revocation, id, version string) *Revocation {
	for i := range list {
		if list[i].Matches(id, version) {
			return &list[i]
		}
	}
	return nil
}

// ParseRevocations reads the "revoked" list of a catalog index.
func ParseRevocations(index []byte) ([]Revocation, error) {
	var c struct {
		Revoked []Revocation `json:"revoked"`
	}
	if err := json.Unmarshal(index, &c); err != nil {
		return nil, err
	}
	out := c.Revoked[:0]
	for _, r := range c.Revoked {
		if ValidID(r.ID) {
			out = append(out, r)
		}
	}
	return out, nil
}

// The last list seen is kept, so a revocation still applies when the
// catalog can't be reached.
func revokedFile(home string) string {
	return filepath.Join(filepath.Dir(UserDir(home)), "revoked.json")
}

func LoadRevocations(home string) []Revocation {
	b, err := os.ReadFile(revokedFile(home))
	if err != nil {
		return nil
	}
	var list []Revocation
	if json.Unmarshal(b, &list) != nil {
		return nil
	}
	return list
}

func SaveRevocations(home string, list []Revocation) error {
	p := revokedFile(home)
	if err := os.MkdirAll(filepath.Dir(p), 0o700); err != nil {
		return err
	}
	if list == nil {
		list = []Revocation{}
	}
	b, _ := json.Marshal(list)
	tmp := p + ".tmp"
	if err := os.WriteFile(tmp, b, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, p)
}
