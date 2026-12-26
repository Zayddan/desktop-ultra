//go:build !unix

package sysmgr

import "errors"

func DeleteTrashed(string, uint32, []string) error { return errors.ErrUnsupported }
