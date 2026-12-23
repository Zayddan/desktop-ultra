//go:build !unix

package docker

import "errors"

func StartShell(string, string, uint32) error {
	return errors.New("not available on this system")
}
