//go:build !linux

package worker

func setProcName() {}

func notDumpable() {}
