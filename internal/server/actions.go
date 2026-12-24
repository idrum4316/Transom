package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"

	"transom/internal/git"
)

// action prepares one mutating git operation from its request body. It
// decodes the body itself, so each action accepts exactly the fields it uses
// and can tell a missing field from a zero value. A malformed body is
// refused here, before anything runs.
//
// The names and bodies here must match ActionBodies in
// web/src/api/actions.ts; TestActionNamesMatchClient checks the names.
type action func(body json.RawMessage) (operation, error)

// operation runs a prepared action and returns what git printed.
type operation func(ctx context.Context, repo *git.Repo) (string, error)

// withBody returns an action that decodes its body strictly into T, and
// whose operation calls fn with it.
func withBody[T any](fn func(ctx context.Context, repo *git.Repo, req T) (string, error)) action {
	return func(body json.RawMessage) (operation, error) {
		var req T
		if err := decodeStrict(body, &req); err != nil {
			return nil, err
		}
		return func(ctx context.Context, repo *git.Repo) (string, error) {
			return fn(ctx, repo, req)
		}, nil
	}
}

// noBody returns an action that takes no fields.
func noBody(fn func(ctx context.Context, repo *git.Repo) (string, error)) action {
	return withBody(func(ctx context.Context, repo *git.Repo, _ struct{}) (string, error) {
		return fn(ctx, repo)
	})
}

func missing(field string) error { return git.Invalid("missing " + field) }

// pathsOrAll is the body of stage and unstage: some paths, or everything.
type pathsOrAll struct {
	Paths []string `json:"paths"`
	All   bool     `json:"all"`
}

func (p pathsOrAll) check() error {
	switch {
	case p.All && p.Paths != nil:
		return git.Invalid("give either paths or all, not both")
	case !p.All && p.Paths == nil:
		return missing("paths")
	}
	return nil
}

// linesBody is the body of stage-lines, unstage-lines and discard-lines:
// changed lines of a file's diff, by number, and the version of the diff
// they were picked from.
type linesBody struct {
	Path    string `json:"path"`
	Version string `json:"version"`
	Old     []int  `json:"old"`
	New     []int  `json:"new"`
}

func (b linesBody) check() error {
	switch {
	case b.Path == "":
		return missing("path")
	case b.Version == "":
		return missing("version")
	case b.Old == nil && b.New == nil:
		return missing("old or new")
	}
	return nil
}

func (b linesBody) lines() git.Lines { return git.Lines{Old: b.Old, New: b.New} }

type refBody struct {
	Ref string `json:"ref"`
}

// withRef is an action whose body is just the required ref.
func withRef(fn func(ctx context.Context, repo *git.Repo, ref string) (string, error)) action {
	return withBody(func(ctx context.Context, repo *git.Repo, req refBody) (string, error) {
		if req.Ref == "" {
			return "", missing("ref")
		}
		return fn(ctx, repo, req.Ref)
	})
}

type stashIndexBody struct {
	Index *int `json:"index"`
}

// stashAction applies, pops or drops the stash the body names. The index is
// required: defaulting to 0 would act on the newest stash.
func stashAction(name string) action {
	return withBody(func(ctx context.Context, repo *git.Repo, req stashIndexBody) (string, error) {
		if req.Index == nil {
			return "", missing("index")
		}
		return repo.StashAction(ctx, name, *req.Index)
	})
}

func resolve(name string) action {
	return noBody(func(ctx context.Context, repo *git.Repo) (string, error) {
		return repo.Resolve(ctx, name)
	})
}

// jobActions are the actions that talk to a remote, and so may take minutes
// or hang. Rather than answering when git is done, they start a job and
// answer 202 Accepted with it straight away; see jobs.go. They must match
// jobActions in web/src/api/actions.ts.
var jobActions = map[string]bool{"fetch": true, "pull": true, "push": true}

var actions = map[string]action{
	"stage": withBody(func(ctx context.Context, repo *git.Repo, req pathsOrAll) (string, error) {
		if err := req.check(); err != nil {
			return "", err
		}
		if req.All {
			return "", repo.StageAll(ctx)
		}
		return "", repo.Stage(ctx, req.Paths)
	}),
	"unstage": withBody(func(ctx context.Context, repo *git.Repo, req pathsOrAll) (string, error) {
		if err := req.check(); err != nil {
			return "", err
		}
		if req.All {
			return "", repo.UnstageAll(ctx)
		}
		return "", repo.Unstage(ctx, req.Paths)
	}),
	"stage-lines": withBody(func(ctx context.Context, repo *git.Repo, req linesBody) (string, error) {
		if err := req.check(); err != nil {
			return "", err
		}
		return "", repo.StageLines(ctx, req.Path, req.Version, req.lines())
	}),
	"unstage-lines": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		linesBody
		OldPath string `json:"oldPath"`
	}) (string, error) {
		if err := req.check(); err != nil {
			return "", err
		}
		return "", repo.UnstageLines(ctx, req.Path, req.OldPath, req.Version, req.lines())
	}),
	"discard-lines": withBody(func(ctx context.Context, repo *git.Repo, req linesBody) (string, error) {
		if err := req.check(); err != nil {
			return "", err
		}
		return "", repo.DiscardLines(ctx, req.Path, req.Version, req.lines())
	}),
	"discard": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Paths []string `json:"paths"`
	}) (string, error) {
		if req.Paths == nil {
			return "", missing("paths")
		}
		return "", repo.Discard(ctx, req.Paths)
	}),
	"commit": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Message *string `json:"message"`
		Amend   bool    `json:"amend"`
	}) (string, error) {
		if req.Message == nil {
			return "", missing("message")
		}
		return repo.CreateCommit(ctx, *req.Message, req.Amend)
	}),
	"checkout": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Ref  string `json:"ref"`
		Kind string `json:"kind"`
	}) (string, error) {
		switch {
		case req.Ref == "":
			return "", missing("ref")
		case req.Kind == "":
			return "", missing("kind")
		}
		return repo.Checkout(ctx, req.Ref, req.Kind)
	}),
	"branch": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Name       string `json:"name"`
		StartPoint string `json:"startPoint"`
		Checkout   bool   `json:"checkout"`
	}) (string, error) {
		if req.Name == "" {
			return "", missing("name")
		}
		return repo.CreateBranch(ctx, req.Name, req.StartPoint, req.Checkout)
	}),
	"branch-delete": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Name  string `json:"name"`
		Force bool   `json:"force"`
	}) (string, error) {
		if req.Name == "" {
			return "", missing("name")
		}
		return repo.DeleteBranch(ctx, req.Name, req.Force)
	}),
	"tag": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Name string `json:"name"`
		Ref  string `json:"ref"`
	}) (string, error) {
		if req.Name == "" {
			return "", missing("name")
		}
		return repo.CreateTag(ctx, req.Name, req.Ref)
	}),
	"tag-delete": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Name string `json:"name"`
	}) (string, error) {
		if req.Name == "" {
			return "", missing("name")
		}
		return repo.DeleteTag(ctx, req.Name)
	}),
	"remote-add": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Name string `json:"name"`
		URL  string `json:"url"`
	}) (string, error) {
		switch {
		case req.Name == "":
			return "", missing("name")
		case req.URL == "":
			return "", missing("url")
		}
		return repo.AddRemote(ctx, req.Name, req.URL)
	}),
	"remote-edit": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Name    string `json:"name"`
		NewName string `json:"newName"`
		URL     string `json:"url"`
	}) (string, error) {
		if req.Name == "" {
			return "", missing("name")
		}
		return repo.EditRemote(ctx, req.Name, req.NewName, req.URL)
	}),
	"remote-remove": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Name string `json:"name"`
	}) (string, error) {
		if req.Name == "" {
			return "", missing("name")
		}
		return repo.RemoveRemote(ctx, req.Name)
	}),
	"fetch": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Remote string `json:"remote"`
	}) (string, error) {
		if req.Remote != "" {
			return repo.FetchRemote(ctx, req.Remote)
		}
		return repo.Fetch(ctx)
	}),
	"pull": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Mode string `json:"mode"`
	}) (string, error) {
		return repo.Pull(ctx, req.Mode)
	}),
	"push": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Force bool `json:"force"`
	}) (string, error) {
		return repo.Push(ctx, req.Force)
	}),
	"stash": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Message          string `json:"message"`
		IncludeUntracked bool   `json:"includeUntracked"`
	}) (string, error) {
		return repo.StashPush(ctx, req.Message, req.IncludeUntracked)
	}),
	"stash-apply": stashAction("apply"),
	"stash-pop":   stashAction("pop"),
	"stash-drop":  stashAction("drop"),
	"cherry-pick": withRef(func(ctx context.Context, repo *git.Repo, ref string) (string, error) {
		return repo.CherryPick(ctx, ref)
	}),
	"revert": withRef(func(ctx context.Context, repo *git.Repo, ref string) (string, error) {
		return repo.Revert(ctx, ref)
	}),
	"reset": withBody(func(ctx context.Context, repo *git.Repo, req struct {
		Ref  string `json:"ref"`
		Mode string `json:"mode"`
	}) (string, error) {
		switch {
		case req.Ref == "":
			return "", missing("ref")
		case req.Mode == "":
			return "", missing("mode")
		}
		return repo.Reset(ctx, req.Ref, req.Mode)
	}),
	"merge": withRef(func(ctx context.Context, repo *git.Repo, ref string) (string, error) {
		return repo.Merge(ctx, ref)
	}),
	"rebase": withRef(func(ctx context.Context, repo *git.Repo, ref string) (string, error) {
		return repo.Rebase(ctx, ref)
	}),
	"continue": resolve("continue"),
	"abort":    resolve("abort"),
}

func (s *server) handleAction(ctx context.Context, repo *git.Repo, w http.ResponseWriter, r *http.Request) (any, error) {
	name := r.PathValue("action")
	act, ok := actions[name]
	if !ok {
		return nil, git.Invalid("unknown action " + strconv.Quote(name))
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxBodyBytes))
	if err != nil {
		return nil, err
	}
	op, err := act(body)
	if err != nil {
		return nil, err
	}
	if jobActions[name] {
		return accepted{s.jobs.start(r.PathValue("repo"), name, repo, op)}, nil
	}
	out, err := op(ctx, repo)
	// Even a failed action can change things, such as a merge that stops
	// on conflicts.
	s.feed.poke(repo)
	if err != nil {
		return nil, err
	}
	return ActionResult{OK: true, Output: out}, nil
}

// decodeStrict decodes one JSON object into v, refusing fields v does not
// have and anything after the object. An empty body counts as {}.
func decodeStrict(body []byte, v any) error {
	if len(bytes.TrimSpace(body)) == 0 {
		body = []byte("{}")
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		var typeErr *json.UnmarshalTypeError
		switch {
		case errors.As(err, &typeErr) && typeErr.Field != "":
			return git.Invalid(fmt.Sprintf("%s must be %s", typeErr.Field, jsonType(typeErr.Type.Kind().String())))
		case strings.HasPrefix(err.Error(), "json: unknown field "):
			return git.Invalid(strings.TrimPrefix(err.Error(), "json: "))
		}
		return git.Invalid("malformed JSON body")
	}
	if _, err := dec.Token(); err != io.EOF {
		return git.Invalid("malformed JSON body")
	}
	return nil
}

// jsonType names a Go kind the way a client would think of it.
func jsonType(kind string) string {
	switch kind {
	case "string":
		return "a string"
	case "bool":
		return "a boolean"
	case "slice", "array":
		return "an array"
	case "struct", "map":
		return "an object"
	case "int", "int64", "float64":
		return "a number"
	}
	return "a " + kind
}
