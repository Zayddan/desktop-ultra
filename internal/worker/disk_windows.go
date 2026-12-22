//go:build windows

package worker

func diskUsage(string) (total, free uint64) { return 0, 0 }
