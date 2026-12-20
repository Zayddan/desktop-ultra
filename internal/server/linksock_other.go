//go:build !linux

package server

// Peer credentials are Linux-only here: no sign-in links elsewhere.
func (s *server) listenLinkSocket(path string) (func(), error) { return func() {}, nil }
