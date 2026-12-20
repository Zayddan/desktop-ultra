package server

import (
	"context"
	"net"
	"syscall"
)

// listenTCP listens with IP_FREEBIND, so an address that does not exist yet
// works: typically docker0's 172.17.0.1 when Desktop Ultra starts before
// Docker at boot (nginx in a container reaches the host there).
func listenTCP(addr string) (net.Listener, error) {
	lc := net.ListenConfig{Control: func(network, _ string, c syscall.RawConn) error {
		var serr error
		err := c.Control(func(fd uintptr) {
			if network == "tcp6" {
				serr = syscall.SetsockoptInt(int(fd), syscall.SOL_IPV6, 78 /* IPV6_FREEBIND */, 1)
			} else {
				serr = syscall.SetsockoptInt(int(fd), syscall.SOL_IP, syscall.IP_FREEBIND, 1)
			}
		})
		if err != nil {
			return err
		}
		if serr != nil && network != "tcp6" {
			return serr
		}
		return nil
	}}
	return lc.Listen(context.Background(), "tcp", addr)
}
