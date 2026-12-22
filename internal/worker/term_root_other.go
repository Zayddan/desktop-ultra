//go:build !linux && !windows

package worker

func rootInSession(int) bool { return false }
