// Package server exposes repositories over a JSON API and serves the
// embedded web client.
package server

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"transom/internal/git"
)

const (
	readTimeout = 60 * time.Second
	// Commits can run slow hooks and network operations can be slow, so
	// mutating requests get a generous budget.
	writeTimeout = 10 * time.Minute
	maxBodyBytes = 4 << 20
)

// Options configures the HTTP handler.
type Options struct {
	Registry *Registry
	// Token is required of every request; empty disables authentication.
	Token string
	// AllowedHosts extends the Host names accepted when authentication is
	// off. Loopback names and IP addresses are always accepted.
	AllowedHosts []string
	// Assets holds the built frontend.
	Assets fs.FS
	// DefaultRepo is the id of the repository to open first.
	DefaultRepo string
	Version     string
}

type server struct {
	opts Options
}

// New returns the handler for the whole application.
func New(opts Options) http.Handler {
	s := &server{opts: opts}
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/meta", s.handleMeta)
	mux.HandleFunc("GET /api/fs", s.handleFS)
	mux.HandleFunc("POST /api/repos", s.handleAddRepo)
	mux.HandleFunc("DELETE /api/repos/{repo}", s.handleRemoveRepo)
	mux.HandleFunc("GET /api/repos/{repo}/status", s.withRepo(s.handleStatus))
	mux.HandleFunc("GET /api/repos/{repo}/refs", s.withRepo(s.handleRefs))
	mux.HandleFunc("GET /api/repos/{repo}/log", s.withRepo(s.handleLog))
	mux.HandleFunc("GET /api/repos/{repo}/commits/{rev}", s.withRepo(s.handleCommit))
	mux.HandleFunc("GET /api/repos/{repo}/commits/{rev}/branches", s.withRepo(s.handleCommitBranches))
	mux.HandleFunc("GET /api/repos/{repo}/diff", s.withRepo(s.handleDiff))
	mux.HandleFunc("POST /api/repos/{repo}/{action}", s.withRepo(s.handleAction))
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		s.fail(w, r, http.StatusNotFound, "no such endpoint")
	})
	mux.Handle("/", newStaticHandler(opts.Assets))

	// Browsers only send cross-origin writes that fail this check, so it
	// stops other sites from driving the API with the user's cookie.
	var h http.Handler = http.NewCrossOriginProtection().Handler(mux)
	h = s.authenticate(h)
	return h
}

type repoHandler func(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error)

// withRepo resolves the {repo} path value and renders the handler's result.
func (s *server) withRepo(fn repoHandler) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		// A write must not be cut short because the browser went away:
		// killing git half way can leave locks behind.
		ctx, timeout := r.Context(), readTimeout
		if r.Method != http.MethodGet {
			ctx, timeout = context.WithoutCancel(ctx), writeTimeout
		}
		ctx, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()

		repo, err := s.opts.Registry.Get(ctx, r.PathValue("repo"))
		if err != nil {
			s.error(w, r, err)
			return
		}
		v, err := fn(ctx, repo, w, r)
		if err != nil {
			s.error(w, r, err)
			return
		}
		s.json(w, r, http.StatusOK, v)
	}
}

func (s *server) json(w http.ResponseWriter, r *http.Request, status int, v any) {
	data, err := json.Marshal(v)
	if err != nil {
		log.Printf("encoding response: %v", err)
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "application/json; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	if len(data) > 1024 && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		h.Set("Content-Encoding", "gzip")
		h.Set("Vary", "Accept-Encoding")
		w.WriteHeader(status)
		gz := gzip.NewWriter(w)
		gz.Write(data)
		gz.Close()
		return
	}
	h.Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(status)
	w.Write(data)
}

func (s *server) fail(w http.ResponseWriter, r *http.Request, status int, msg string) {
	s.json(w, r, status, map[string]string{"error": msg})
}

func (s *server) error(w http.ResponseWriter, r *http.Request, err error) {
	var ge *git.Error
	var tooLarge *http.MaxBytesError
	switch {
	case errors.Is(err, errNotFound):
		s.fail(w, r, http.StatusNotFound, "repository not found")
	case errors.Is(err, git.ErrInvalid):
		s.fail(w, r, http.StatusBadRequest, strings.TrimPrefix(err.Error(), git.ErrInvalid.Error()+": "))
	case errors.As(err, &ge):
		// git understood the request and refused; its message is the answer.
		s.fail(w, r, http.StatusUnprocessableEntity, ge.Error())
	case errors.As(err, &tooLarge):
		s.fail(w, r, http.StatusRequestEntityTooLarge, "request body too large")
	case errors.Is(err, context.Canceled):
		// The browser gave up; nobody is listening for a reply.
	default:
		log.Printf("%s %s: %v", r.Method, r.URL.Path, err)
		s.fail(w, r, http.StatusInternalServerError, err.Error())
	}
}

func decode(w http.ResponseWriter, r *http.Request, v any) error {
	body := http.MaxBytesReader(w, r.Body, maxBodyBytes)
	if err := json.NewDecoder(body).Decode(v); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			return err
		}
		return git.Invalid("malformed JSON body")
	}
	return nil
}

func (s *server) handleMeta(w http.ResponseWriter, r *http.Request) {
	s.json(w, r, http.StatusOK, map[string]any{
		"version":     s.opts.Version,
		"repos":       s.opts.Registry.List(),
		"defaultRepo": s.opts.DefaultRepo,
	})
}

func (s *server) handleAddRepo(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Path string `json:"path"`
	}
	if err := decode(w, r, &req); err != nil {
		s.error(w, r, err)
		return
	}
	path := expandHome(strings.TrimSpace(req.Path))
	if path == "" {
		s.fail(w, r, http.StatusBadRequest, "missing path")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), readTimeout)
	defer cancel()
	info, err := s.opts.Registry.Add(ctx, path)
	if err != nil {
		s.fail(w, r, http.StatusUnprocessableEntity, err.Error())
		return
	}
	s.json(w, r, http.StatusOK, info)
}

func (s *server) handleRemoveRepo(w http.ResponseWriter, r *http.Request) {
	if err := s.opts.Registry.Remove(r.PathValue("repo")); err != nil {
		s.error(w, r, err)
		return
	}
	s.json(w, r, http.StatusOK, map[string]bool{"ok": true})
}

func (s *server) handleStatus(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error) {
	return repo.Status(ctx)
}

func (s *server) handleRefs(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error) {
	return repo.Refs(ctx)
}

func (s *server) handleLog(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	skip, _ := strconv.Atoi(q.Get("skip"))
	return repo.Log(ctx, git.LogOptions{
		Limit:     limit,
		Skip:      skip,
		Refs:      q["ref"],
		Query:     q.Get("q"),
		SkipPaths: q.Get("paths") == "0",
	})
}

func (s *server) handleCommit(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error) {
	return repo.Commit(ctx, r.PathValue("rev"))
}

func (s *server) handleCommitBranches(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error) {
	return repo.Containing(ctx, r.PathValue("rev"))
}

func (s *server) handleDiff(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error) {
	q := r.URL.Query()
	req := git.DiffRequest{
		Commit:           q.Get("commit"),
		Scope:            q.Get("scope"),
		Path:             q.Get("path"),
		OldPath:          q.Get("oldPath"),
		IgnoreWhitespace: q.Get("w") == "1",
	}
	if q.Get("full") == "1" {
		req.Context = -1
	}
	return repo.Diff(ctx, req)
}

type actionRequest struct {
	Paths            []string `json:"paths"`
	All              bool     `json:"all"`
	Message          string   `json:"message"`
	Amend            bool     `json:"amend"`
	Ref              string   `json:"ref"`
	Kind             string   `json:"kind"`
	Name             string   `json:"name"`
	StartPoint       string   `json:"startPoint"`
	Checkout         bool     `json:"checkout"`
	Force            bool     `json:"force"`
	Mode             string   `json:"mode"`
	Index            int      `json:"index"`
	IncludeUntracked bool     `json:"includeUntracked"`
}

func (s *server) handleAction(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error) {
	var req actionRequest
	if r.ContentLength != 0 {
		if err := decode(w, r, &req); err != nil {
			return nil, err
		}
	}
	var out string
	var err error
	switch action := r.PathValue("action"); action {
	case "stage":
		if req.All {
			err = repo.StageAll(ctx)
		} else {
			err = repo.Stage(ctx, req.Paths)
		}
	case "unstage":
		if req.All {
			err = repo.UnstageAll(ctx)
		} else {
			err = repo.Unstage(ctx, req.Paths)
		}
	case "discard":
		err = repo.Discard(ctx, req.Paths)
	case "commit":
		out, err = repo.CreateCommit(ctx, req.Message, req.Amend)
	case "checkout":
		out, err = repo.Checkout(ctx, req.Ref, req.Kind)
	case "branch":
		out, err = repo.CreateBranch(ctx, req.Name, req.StartPoint, req.Checkout)
	case "branch-delete":
		out, err = repo.DeleteBranch(ctx, req.Name, req.Force)
	case "tag":
		out, err = repo.CreateTag(ctx, req.Name, req.Ref)
	case "tag-delete":
		out, err = repo.DeleteTag(ctx, req.Name)
	case "fetch":
		out, err = repo.Fetch(ctx)
	case "pull":
		out, err = repo.Pull(ctx, req.Mode)
	case "push":
		out, err = repo.Push(ctx, req.Force)
	case "stash":
		out, err = repo.StashPush(ctx, req.Message, req.IncludeUntracked)
	case "stash-apply", "stash-pop", "stash-drop":
		out, err = repo.StashAction(ctx, strings.TrimPrefix(action, "stash-"), req.Index)
	case "cherry-pick":
		out, err = repo.CherryPick(ctx, req.Ref)
	case "revert":
		out, err = repo.Revert(ctx, req.Ref)
	case "reset":
		out, err = repo.Reset(ctx, req.Ref, req.Mode)
	case "merge":
		out, err = repo.Merge(ctx, req.Ref)
	case "rebase":
		out, err = repo.Rebase(ctx, req.Ref)
	case "continue", "abort":
		out, err = repo.Resolve(ctx, action)
	default:
		return nil, git.Invalid("unknown action " + strconv.Quote(action))
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{"ok": true, "output": out}, nil
}
