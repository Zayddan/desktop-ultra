// Package web embeds the built SolidJS desktop (web/dist) into the binary.
package web

import "embed"

// Dist holds the production build of the UI. Run `npm run build` in this
// directory (or `make web`) before `go build`.
//
//go:embed all:dist
var Dist embed.FS
