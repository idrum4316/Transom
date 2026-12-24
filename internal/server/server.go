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
	"net/url"
	"strconv"
	"strings"
	"time"

	"transom/internal/git"
)

const (
	readTimeout = 60 * time.Second
	// Commits can run slow hooks, so mutating requests get a generous
	// budget. Network operations run as jobs instead; see jobs.go.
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
	opts  Options
	jobs  *jobStore
	feed  *feed
	fonts loginFonts
}

// New returns the handler for the whole application.
func New(opts Options) http.Handler {
	return newServer(opts).handler()
}

func newServer(opts Options) *server {
	s := &server{opts: opts, jobs: newJobStore(), feed: newFeed(), fonts: findLoginFonts(opts.Assets)}
	s.jobs.after = s.feed.poke
	return s
}

func (s *server) handler() http.Handler {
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
	mux.HandleFunc("GET /api/repos/{repo}/commits/{rev}/in-graph", s.withRepo(s.handleInGraph))
	mux.HandleFunc("GET /api/repos/{repo}/compare", s.withRepo(s.handleCompare))
	mux.HandleFunc("GET /api/repos/{repo}/diff", s.withRepo(s.handleDiff))
	mux.HandleFunc("GET /api/repos/{repo}/submodules", s.withRepo(s.handleSubmodules))
	mux.HandleFunc("GET /api/repos/{repo}/events", s.handleEvents)
	mux.HandleFunc("GET /api/repos/{repo}/jobs", s.handleJobs)
	mux.HandleFunc("GET /api/repos/{repo}/jobs/{id}", s.handleJob)
	mux.HandleFunc("DELETE /api/repos/{repo}/jobs/{id}", s.handleCancelJob)
	mux.HandleFunc("POST /api/repos/{repo}/{action}", s.withRepo(s.handleAction))
	mux.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		s.fail(w, r, http.StatusNotFound, "no such endpoint")
	})
	mux.Handle("/", newStaticHandler(s.opts.Assets))

	// Browsers only send cross-origin writes that fail this check, so it
	// stops other sites from driving the API with the user's cookie.
	var h http.Handler = http.NewCrossOriginProtection().Handler(mux)
	h = s.authenticate(h)
	return h
}

type repoHandler func(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error)

// accepted wraps a repoHandler's result to answer 202 Accepted with it.
type accepted struct{ v any }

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
		if a, ok := v.(accepted); ok {
			s.json(w, r, http.StatusAccepted, a.v)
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
	s.json(w, r, status, ErrorResponse{Error: msg})
}

func (s *server) error(w http.ResponseWriter, r *http.Request, err error) {
	if errors.Is(err, context.Canceled) {
		// The browser gave up; nobody is listening for a reply.
		return
	}
	status, resp := errorResponse(err)
	if status == http.StatusInternalServerError {
		log.Printf("%s %s: %v", r.Method, r.URL.Path, err)
	}
	s.json(w, r, status, resp)
}

// errorResponse is the status and body that report err.
func errorResponse(err error) (int, ErrorResponse) {
	var ge *git.Error
	var tooLarge *http.MaxBytesError
	switch {
	case errors.Is(err, errNotFound):
		return http.StatusNotFound, ErrorResponse{Error: "repository not found"}
	case errors.Is(err, errJobNotFound):
		return http.StatusNotFound, ErrorResponse{Error: "job not found"}
	case errors.Is(err, git.ErrInvalid):
		return http.StatusBadRequest, ErrorResponse{Error: strings.TrimPrefix(err.Error(), git.ErrInvalid.Error()+": ")}
	case errors.Is(err, git.ErrStale):
		return http.StatusConflict, ErrorResponse{Error: err.Error()}
	case errors.As(err, &ge):
		// git understood the request and refused; its message is the answer.
		return http.StatusUnprocessableEntity, ErrorResponse{Error: ge.Error(), Code: ge.Code}
	case errors.As(err, &tooLarge):
		return http.StatusRequestEntityTooLarge, ErrorResponse{Error: "request body too large"}
	}
	return http.StatusInternalServerError, ErrorResponse{Error: err.Error()}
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
	s.json(w, r, http.StatusOK, Meta{
		Version:     s.opts.Version,
		Repos:       s.opts.Registry.List(),
		DefaultRepo: s.opts.DefaultRepo,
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
	s.json(w, r, http.StatusOK, OK{OK: true})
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
		View:      graphView(q),
		Query:     q.Get("q"),
		SkipPaths: q.Get("paths") == "0",
	})
}

// graphView reads the refs a log follows from its query: scope, then any
// number of hide and show, both full ref names.
func graphView(q url.Values) git.GraphView {
	return git.GraphView{Scope: q.Get("scope"), Hide: q["hide"], Show: q["show"]}
}

func (s *server) handleCommit(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error) {
	return repo.Commit(ctx, r.PathValue("rev"))
}

func (s *server) handleInGraph(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error) {
	in, err := repo.InGraph(ctx, r.PathValue("rev"), graphView(r.URL.Query()))
	if err != nil {
		return nil, err
	}
	return InGraph{InGraph: in}, nil
}

func (s *server) handleCommitBranches(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error) {
	return repo.Containing(ctx, r.PathValue("rev"))
}

func (s *server) handleCompare(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error) {
	q := r.URL.Query()
	return repo.Compare(ctx, q.Get("from"), q.Get("to"), q.Get("mode"))
}

func (s *server) handleDiff(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error) {
	q := r.URL.Query()
	req := git.DiffRequest{
		Commit:           q.Get("commit"),
		Base:             q.Get("base"),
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

func (s *server) handleSubmodules(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error) {
	return repo.Submodules(ctx)
}
