package server

import (
	"bytes"
	"compress/gzip"
	"crypto/sha1"
	"encoding/hex"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
)

// staticHandler serves the embedded frontend. Unknown paths get index.html so
// the client-side router can handle them.
type staticHandler struct {
	fsys  fs.FS
	mu    sync.Mutex
	cache map[string]*asset
}

type asset struct {
	data  []byte
	gz    []byte
	ctype string
	etag  string
}

func newStaticHandler(fsys fs.FS) *staticHandler {
	return &staticHandler{fsys: fsys, cache: map[string]*asset{}}
}

func compressible(ctype string) bool {
	return strings.HasPrefix(ctype, "text/") ||
		strings.Contains(ctype, "javascript") ||
		strings.Contains(ctype, "json") ||
		strings.Contains(ctype, "svg")
}

func (h *staticHandler) load(name string) *asset {
	h.mu.Lock()
	defer h.mu.Unlock()
	if a, ok := h.cache[name]; ok {
		return a
	}
	data, err := fs.ReadFile(h.fsys, name)
	if err != nil {
		return nil
	}
	a := &asset{data: data, ctype: mime.TypeByExtension(path.Ext(name))}
	if a.ctype == "" {
		a.ctype = http.DetectContentType(data)
	}
	sum := sha1.Sum(data)
	a.etag = `"` + hex.EncodeToString(sum[:8]) + `"`
	if len(data) > 1024 && compressible(a.ctype) {
		var buf bytes.Buffer
		gz, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
		gz.Write(data)
		gz.Close()
		a.gz = buf.Bytes()
	}
	h.cache[name] = a
	return a
}

func (h *staticHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	name := strings.TrimPrefix(path.Clean("/"+r.URL.Path), "/")
	a := (*asset)(nil)
	if name != "" && name != "index.html" {
		a = h.load(name)
	}
	hashed := a != nil && strings.HasPrefix(name, "assets/")
	if a == nil {
		// A missing file with an extension is a real 404; anything else is
		// a client-side route.
		if path.Ext(name) != "" && name != "index.html" {
			http.NotFound(w, r)
			return
		}
		if a = h.load("index.html"); a == nil {
			http.Error(w, "transom: the frontend is not built into this binary. Run `make build`.", http.StatusServiceUnavailable)
			return
		}
	}

	hdr := w.Header()
	hdr.Set("Content-Type", a.ctype)
	hdr.Set("ETag", a.etag)
	hdr.Set("X-Content-Type-Options", "nosniff")
	if hashed {
		// Vite puts a content hash in these names.
		hdr.Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		hdr.Set("Cache-Control", "no-cache")
	}
	if r.Header.Get("If-None-Match") == a.etag {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	body := a.data
	if a.gz != nil {
		hdr.Set("Vary", "Accept-Encoding")
		if strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			hdr.Set("Content-Encoding", "gzip")
			body = a.gz
		}
	}
	hdr.Set("Content-Length", strconv.Itoa(len(body)))
	if r.Method == http.MethodHead {
		return
	}
	w.Write(body)
}
