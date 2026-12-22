//go:build !linux

package sandbox

import (
	"fmt"
	"os"
)

func Check() Support { return Support{} }

func Main([]string) {
	fmt.Fprintln(os.Stderr, "desktop-ultra sandbox: Linux only")
	os.Exit(126)
}
