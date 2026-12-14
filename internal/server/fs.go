package server

import (
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const maxDirEntries = 60

type dirEntry struct {
	Name string `json:"name"`
	Path string `json:"path"`
	// Repo is set when the directory is a git work tree.
	Repo bool `json:"repo"`
}

func expandHome(p string) string {
	if p == "~" || strings.HasPrefix(p, "~/") {
		if home, err := os.UserHomeDir(); err == nil {
			return filepath.Join(home, strings.TrimPrefix(p, "~"))
		}
	}
	return p
}

// handleFS completes a partially typed directory path, so a repository can
// be opened without remembering its exact location on the server.
func (s *server) handleFS(w http.ResponseWriter, r *http.Request) {
	typed := r.URL.Query().Get("path")
	if typed == "" {
		typed = "~/"
	}
	full := expandHome(typed)
	if !filepath.IsAbs(full) {
		s.fail(w, r, http.StatusBadRequest, "path must be absolute or start with ~/")
		return
	}
	dir, prefix := full, ""
	if !strings.HasSuffix(typed, "/") {
		dir, prefix = filepath.Dir(full), filepath.Base(full)
	}
	dir = filepath.Clean(dir)

	entries := []dirEntry{}
	list, _ := os.ReadDir(dir)
	lower := strings.ToLower(prefix)
	for _, e := range list {
		name := e.Name()
		if !strings.HasPrefix(strings.ToLower(name), lower) {
			continue
		}
		if strings.HasPrefix(name, ".") && !strings.HasPrefix(prefix, ".") {
			continue
		}
		p := filepath.Join(dir, name)
		if fi, err := os.Stat(p); err != nil || !fi.IsDir() {
			continue
		}
		_, gitErr := os.Stat(filepath.Join(p, ".git"))
		entries = append(entries, dirEntry{Name: name, Path: p, Repo: gitErr == nil})
	}
	sort.Slice(entries, func(i, j int) bool {
		if entries[i].Repo != entries[j].Repo {
			return entries[i].Repo
		}
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})
	if len(entries) > maxDirEntries {
		entries = entries[:maxDirEntries]
	}
	_, selfErr := os.Stat(filepath.Join(dir, ".git"))
	s.json(w, r, http.StatusOK, map[string]any{
		"dir":     dir,
		"dirRepo": selfErr == nil,
		"entries": entries,
	})
}
