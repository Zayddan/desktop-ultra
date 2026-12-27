//go:build !unix

package worker

import "io/fs"

func keepOwner(string, fs.FileInfo, bool) error { return nil }
