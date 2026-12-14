package server

import (
	"context"
	"crypto/rand"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sync"

	"transom/internal/git"
)

// RepoInfo identifies a repository the server knows about.
type RepoInfo struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Path string `json:"path"`
}

type stateFile struct {
	Token string     `json:"token,omitempty"`
	Repos []RepoInfo `json:"repos"`
}

// Registry is the list of known repositories, remembered across restarts
// together with the access token.
type Registry struct {
	mu    sync.Mutex
	file  string
	state stateFile
	open  map[string]*git.Repo
}

var errNotFound = errors.New("not found")

// LoadRegistry reads the state file; a missing file is an empty registry.
// With an empty file name nothing is persisted.
func LoadRegistry(file string) (*Registry, error) {
	g := &Registry{file: file, open: map[string]*git.Repo{}}
	if file == "" {
		return g, nil
	}
	data, err := os.ReadFile(file)
	if errors.Is(err, os.ErrNotExist) {
		return g, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, &g.state); err != nil {
		return nil, err
	}
	return g, nil
}

func (g *Registry) save() error {
	if g.file == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(g.file), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(g.state, "", "  ")
	if err != nil {
		return err
	}
	tmp := g.file + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, g.file)
}

// Token returns the persisted access token, creating one on first use.
func (g *Registry) Token() (string, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.state.Token != "" {
		return g.state.Token, nil
	}
	buf := make([]byte, 20)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	g.state.Token = hex.EncodeToString(buf)
	return g.state.Token, g.save()
}

// List returns the known repositories in the order they were added.
func (g *Registry) List() []RepoInfo {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]RepoInfo{}, g.state.Repos...)
}

var unsafeIDChars = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

// Add registers the work tree containing path and returns its entry. Adding
// a repository twice returns the existing entry.
func (g *Registry) Add(ctx context.Context, path string) (RepoInfo, error) {
	repo, err := git.Open(ctx, path)
	if err != nil {
		return RepoInfo{}, err
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	for _, info := range g.state.Repos {
		if info.Path == repo.Path {
			g.open[info.ID] = repo
			return info, nil
		}
	}
	id := unsafeIDChars.ReplaceAllString(repo.Name(), "-")
	if id == "" || id == "." || id == ".." {
		id = "repo"
	}
	for _, info := range g.state.Repos {
		if info.ID == id {
			sum := sha1.Sum([]byte(repo.Path))
			id += "-" + hex.EncodeToString(sum[:])[:6]
			break
		}
	}
	info := RepoInfo{ID: id, Name: repo.Name(), Path: repo.Path}
	g.state.Repos = append(g.state.Repos, info)
	g.open[id] = repo
	return info, g.save()
}

// Remove forgets a repository. Nothing on disk is touched.
func (g *Registry) Remove(id string) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	for i, info := range g.state.Repos {
		if info.ID == id {
			g.state.Repos = append(g.state.Repos[:i], g.state.Repos[i+1:]...)
			delete(g.open, id)
			return g.save()
		}
	}
	return errNotFound
}

// Get opens the repository registered under id.
func (g *Registry) Get(ctx context.Context, id string) (*git.Repo, error) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if repo, ok := g.open[id]; ok {
		return repo, nil
	}
	for _, info := range g.state.Repos {
		if info.ID == id {
			repo, err := git.Open(ctx, info.Path)
			if err != nil {
				return nil, err
			}
			g.open[id] = repo
			return repo, nil
		}
	}
	return nil, errNotFound
}
