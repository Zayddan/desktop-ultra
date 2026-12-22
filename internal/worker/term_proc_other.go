//go:build !linux && !windows

package worker

func rootInSession(int) bool  { return false }
func commandRunning(int) bool { return false }
