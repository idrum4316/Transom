// Package web carries the built frontend inside the Go binary.
package web

import (
	"embed"
	"io/fs"
)

// dist is produced by `npm run build`. A placeholder keeps the directory
// present so the Go code compiles before the frontend has been built.
//
//go:embed all:dist
var dist embed.FS

// Assets returns the built frontend rooted at its index.html.
func Assets() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err)
	}
	return sub
}
