package server

import (
	"bytes"
	"flag"
	"os"
	"path/filepath"
	"testing"

	"transom/internal/git"
	"transom/internal/tsgen"
)

var update = flag.Bool("update", false, "rewrite web/src/api/types.ts")

var typesFile = filepath.Join("..", "..", "web", "src", "api", "types.ts")

// typeScript renders every type the API sends as web/src/api/types.ts.
func typeScript(t *testing.T) []byte {
	t.Helper()
	docs, err := tsgen.ParseDocs(".", filepath.Join("..", "git"))
	if err != nil {
		t.Fatal(err)
	}
	g := tsgen.Generator{
		Header: `Code generated from the Go types in internal/git and internal/server. DO NOT EDIT.
Regenerate with "make types" after changing them.`,
		Docs: docs,
	}
	g.Enum("ChangeKind", "How a file changed.", git.ChangeKinds...)
	g.Enum("RepoState", "An operation in progress; empty when there is none.", git.RepoStates...)
	g.Enum("RefType", "A local branch (head), remote-tracking branch or tag.", git.RefTypes...)
	g.Enum("GraphScope", "Which branches the history graph follows.", git.GraphScopes...)
	g.Enum("CompareMode", "What a comparison takes its file changes against: where the two diverged, the one itself, or its parent.", git.CompareModes...)
	g.Enum("DiffLineKind", "Context, added or deleted.", git.DiffLineKinds...)
	g.Enum("ErrorCode", "Failures the client may handle specially; see ErrorResponse.code.", git.ErrorCodes...)
	g.Enum("JobState", "Where a job is: running, or how it ended.", JobStates...)

	// One per response, in the order of the routes in New.
	g.Type(Meta{})
	g.Type(DirListing{})
	g.Type(OK{})
	g.Type(git.Status{})
	g.Type(git.Refs{})
	g.Type(git.Commit{})
	g.Type(git.CommitDetail{})
	g.Type(InGraph{})
	g.Type(git.Comparison{})
	g.Type(git.FileDiff{})
	g.Type(git.Submodule{})
	g.Type(Change{})
	g.Type(ActionResult{})
	g.Type(Job{})
	g.Type(ErrorResponse{})

	out, err := g.Generate()
	if err != nil {
		t.Fatal(err)
	}
	return out
}

// TestTypeScript checks that the client's API types match the Go types the
// server encodes. Run with -update (make types) to regenerate them.
func TestTypeScript(t *testing.T) {
	want := typeScript(t)
	if *update {
		if err := os.WriteFile(typesFile, want, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	got, err := os.ReadFile(typesFile)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Errorf("%s is out of date with the Go API types: run make types", typesFile)
	}
}
