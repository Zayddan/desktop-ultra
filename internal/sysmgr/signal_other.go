//go:build !unix

package sysmgr

import "errors"

func sendSignal(pid int, name string) error {
	return errors.New("signals are not supported on this platform")
}
