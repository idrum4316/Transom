package server

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sync"
)

// stateData is the content of the state file.
type stateData struct {
	Token string     `json:"token,omitempty"`
	Repos []RepoInfo `json:"repos"`
}

// State is what the server remembers across restarts, kept in one JSON file
// readable only by its owner. Each setter writes the whole file.
type State struct {
	mu   sync.Mutex
	file string
	data stateData
}

// LoadState reads the state file; a missing file is an empty state. With an
// empty file name nothing is persisted.
func LoadState(file string) (*State, error) {
	s := &State{file: file}
	if file == "" {
		return s, nil
	}
	data, err := os.ReadFile(file)
	if errors.Is(err, os.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, &s.data); err != nil {
		return nil, err
	}
	return s, nil
}

// save writes the file; s.mu must be held.
func (s *State) save() error {
	if s.file == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(s.file), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.file + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.file)
}

// Token returns the persisted access token, creating one on first use.
func (s *State) Token() (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.data.Token != "" {
		return s.data.Token, nil
	}
	buf := make([]byte, 20)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	s.data.Token = hex.EncodeToString(buf)
	return s.data.Token, s.save()
}

// Repos returns the saved list of repositories.
func (s *State) Repos() []RepoInfo {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]RepoInfo{}, s.data.Repos...)
}

// SetRepos replaces the saved list of repositories.
func (s *State) SetRepos(repos []RepoInfo) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data.Repos = append([]RepoInfo{}, repos...)
	return s.save()
}
