//go:build windows

package worker

func diskUsage(path string) (total, free uint64) { return 0, 0 }
