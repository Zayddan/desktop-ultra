package worker

import (
	"context"
	"os"
	"time"

	"desktop-ultra/internal/apps"
)

func (p *appState) revocation(m *apps.Manifest) *apps.Revocation {
	p.revMu.RLock()
	defer p.revMu.RUnlock()
	if rv := apps.FindRevocation(p.revoked, m.ID, m.Version); rv != nil {
		c := *rv
		return &c
	}
	return nil
}

func revokedText(m *apps.Manifest, rv *apps.Revocation) string {
	s := m.Name + " " + m.Version + " was withdrawn from the app catalog"
	if rv.Reason != "" {
		s += ": " + rv.Reason
	}
	return s
}

func (h *handler) setRevocations(list []apps.Revocation) {
	ps := h.apps
	ps.revMu.Lock()
	ps.revoked = list
	ps.revMu.Unlock()
	apps.SaveRevocations(h.env.Home, list)

	ps.mu.Lock()
	ids := make([]string, 0, len(ps.backends))
	for id := range ps.backends {
		ids = append(ids, id)
	}
	ps.mu.Unlock()
	for _, id := range ids {
		if p, ok := apps.Find(h.env.Home, id); ok && ps.revocation(p.Manifest) != nil {
			ps.stopBackend(id)
		}
	}
}

// watchRevocations checks the catalog at start, then every six hours, even
// if nobody opens Discover.
func (h *handler) watchRevocations() {
	h.apps.revMu.Lock()
	h.apps.revoked = apps.LoadRevocations(h.env.Home)
	h.apps.revMu.Unlock()
	url := os.Getenv("DU_APP_CATALOG")
	if url == "" {
		return
	}
	for {
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		h.fetchCatalog(ctx, url, true)
		cancel()
		time.Sleep(6 * time.Hour)
	}
}
