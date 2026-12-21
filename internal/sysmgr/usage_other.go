//go:build !unix

package sysmgr

import (
	"context"
	"errors"
)

func DirUsage(ctx context.Context, dir string) (*Usage, error) {
	return nil, errors.New("not supported on this system")
}
