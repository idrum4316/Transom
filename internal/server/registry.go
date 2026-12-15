package server

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"errors"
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

// Registry is the list of known repositories and the lookup of an open
// repository by id. The list is saved in State.
type Registry struct {
	mu    sync.Mutex
	state *State
	repos []RepoInfo
	open  map[string]*git.Repo
}

var errNotFound = errors.New("not found")

// NewRegistry starts from the repositories saved in state.
func NewRegistry(state *State) *Registry {
	return &Registry{state: state, repos: state.Repos(), open: map[string]*git.Repo{}}
}

// save writes the list to the state file; g.mu must be held.
func (g *Registry) save() error {
	return g.state.SetRepos(g.repos)
}

// List returns the known repositories in the order they were added.
func (g *Registry) List() []RepoInfo {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]RepoInfo{}, g.repos...)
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
	for _, info := range g.repos {
		if info.Path == repo.Path {
			g.open[info.ID] = repo
			return info, nil
		}
	}
	id := unsafeIDChars.ReplaceAllString(repo.Name(), "-")
	if id == "" || id == "." || id == ".." {
		id = "repo"
	}
	for _, info := range g.repos {
		if info.ID == id {
			sum := sha1.Sum([]byte(repo.Path))
			id += "-" + hex.EncodeToString(sum[:])[:6]
			break
		}
	}
	info := RepoInfo{ID: id, Name: repo.Name(), Path: repo.Path}
	g.repos = append(g.repos, info)
	g.open[id] = repo
	return info, g.save()
}

// Remove forgets a repository. Nothing on disk is touched.
func (g *Registry) Remove(id string) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	for i, info := range g.repos {
		if info.ID == id {
			g.repos = append(g.repos[:i], g.repos[i+1:]...)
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
	for _, info := range g.repos {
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
