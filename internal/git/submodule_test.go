package git

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

// subFixture is a repository with a submodule at vendor/lib, cloned from a
// repository whose main branch has commits lib1, lib2 and lib3, each
// writing a.txt. lib1 is recorded and checked out, detached.
type subFixture struct {
	*testRepo
	// lib holds the ids of lib1, lib2 and lib3.
	lib [3]string
	// dir is the submodule's work tree.
	dir string
	// added is the commit that added the submodule.
	added string
	// src is the repository it was cloned from.
	src string
}

func newSubFixture(t *testing.T) *subFixture {
	t.Helper()
	r := newTestRepo(t)
	src := t.TempDir()
	r.gitIn(src, "init", "-q", "-b", "main")
	f := &subFixture{testRepo: r, dir: filepath.Join(r.Path, "vendor", "lib"), src: src}
	for i, text := range []string{"one\n", "two\n", "three\n"} {
		if err := os.WriteFile(filepath.Join(src, "a.txt"), []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
		r.gitIn(src, "add", "a.txt")
		r.gitIn(src, "commit", "-q", "-m", "lib"+string(rune('1'+i)))
		f.lib[i] = r.gitIn(src, "rev-parse", "HEAD")
	}

	r.write("main.txt", "x\n")
	r.commit("base")
	// Git refuses to clone a local path for a submodule unless told to.
	r.git("-c", "protocol.file.allow=always", "submodule", "add", "-q", src, "vendor/lib")
	f.sub("switch", "-q", "--detach", f.lib[0])
	f.added = r.commit("add lib")
	return f
}

// sub runs git in the submodule.
func (f *subFixture) sub(args ...string) string {
	f.t.Helper()
	return f.gitIn(f.dir, args...)
}

func (f *subFixture) subHead() string {
	f.t.Helper()
	return f.sub("rev-parse", "HEAD")
}

// libStatus is vendor/lib's entry in Status, or nil when it has none.
func (f *subFixture) libStatus() *FileStatus {
	f.t.Helper()
	for _, fs := range must[*Status](f.t)(f.Status(ctx)).Files {
		if fs.Path == "vendor/lib" {
			return &fs
		}
	}
	return nil
}

func (f *subFixture) libDiff(req DiffRequest) *SubmoduleDiff {
	f.t.Helper()
	req.Path = "vendor/lib"
	d := must[*FileDiff](f.t)(f.Diff(ctx, req))
	if d.Submodule == nil {
		f.t.Fatalf("diff %+v of vendor/lib has no Submodule: %+v", req, d)
	}
	if len(d.Hunks) != 0 || d.Additions != 0 || d.Deletions != 0 {
		f.t.Errorf("diff %+v of vendor/lib has lines: %+v", req, d)
	}
	return d.Submodule
}

// subjects lists the subjects of commits, marking removed ones with "-".
func subjects(commits []SubmoduleCommit) []string {
	out := []string{}
	for _, c := range commits {
		s := c.Subject
		if c.Removed {
			s = "-" + s
		}
		out = append(out, s)
	}
	return out
}

func TestSubmoduleStatusAndDiff(t *testing.T) {
	f := newSubFixture(t)
	if fs := f.libStatus(); fs != nil {
		t.Fatalf("a clean submodule is listed: %+v", fs)
	}

	// Only untracked files inside: git diff prints nothing for that.
	if err := os.WriteFile(filepath.Join(f.dir, "u.txt"), []byte("u\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if fs := f.libStatus(); fs == nil || fs.Unstaged != KindModified || !reflect.DeepEqual(fs.Submodule, &SubmoduleStatus{Untracked: true}) {
		t.Errorf("untracked files inside: status %+v", fs)
	}
	s := f.libDiff(DiffRequest{Scope: "unstaged"})
	if s.Old != f.lib[0] || s.New != f.lib[0] || !s.Untracked || s.Modified || len(s.Commits) != 0 {
		t.Errorf("untracked files inside: diff %+v", s)
	}

	// A tracked file changed too, still at the recorded commit: git prints
	// its commit line against a "-dirty" one, with no index line, which
	// libDiff checks is not taken for lines of text.
	if err := os.WriteFile(filepath.Join(f.dir, "a.txt"), []byte("mine\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	s = f.libDiff(DiffRequest{Scope: "unstaged"})
	if s.Old != f.lib[0] || s.New != f.lib[0] || !s.Modified || !s.Untracked || len(s.Commits) != 0 {
		t.Errorf("changed files inside: diff %+v", s)
	}
	f.sub("checkout", "-q", "--", "a.txt")

	// Another commit checked out, and a tracked file changed.
	f.sub("switch", "-q", "--detach", f.lib[2])
	if err := os.WriteFile(filepath.Join(f.dir, "a.txt"), []byte("mine\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if fs := f.libStatus(); fs == nil || !reflect.DeepEqual(fs.Submodule, &SubmoduleStatus{Commit: true, Modified: true, Untracked: true}) {
		t.Errorf("moved and changed: status %+v", fs)
	}
	s = f.libDiff(DiffRequest{Scope: "unstaged"})
	if s.Old != f.lib[0] || s.New != f.lib[2] || s.Added != 2 || s.Removed != 0 || s.Missing || !s.Modified || !s.Untracked {
		t.Errorf("moved and changed: diff %+v", s)
	}
	if got, want := subjects(s.Commits), []string{"lib3", "lib2"}; !reflect.DeepEqual(got, want) {
		t.Errorf("commits between = %q, want %q", got, want)
	}
	f.sub("checkout", "-q", "--", "a.txt")
	if err := os.Remove(filepath.Join(f.dir, "u.txt")); err != nil {
		t.Fatal(err)
	}

	// Moving between two commits other than the recorded one leaves git
	// status's output as it was, and a commit made in the submodule leaves
	// its files as they were too; the hash must move all the same.
	before := must[*Status](t)(f.Status(ctx)).WorktreeHash
	f.sub("commit", "-q", "--allow-empty", "-m", "made inside")
	if after := must[*Status](t)(f.Status(ctx)).WorktreeHash; after == before {
		t.Error("WorktreeHash did not change when a commit was made in the submodule")
	}
	f.sub("switch", "-q", "--detach", f.lib[1])

	// Staged, the change is HEAD's commit against the index's.
	if err := f.Stage(ctx, []string{"vendor/lib"}); err != nil {
		t.Fatal(err)
	}
	if fs := f.libStatus(); fs == nil || fs.Staged != KindModified || fs.Unstaged != "" {
		t.Errorf("staged: status %+v", fs)
	}
	s = f.libDiff(DiffRequest{Scope: "staged"})
	if s.Old != f.lib[0] || s.New != f.lib[1] || s.Added != 1 || subjects(s.Commits)[0] != "lib2" {
		t.Errorf("staged: diff %+v", s)
	}

	// Committed, it is listed without line counts, and its diff is the same.
	must[string](t)(f.CreateCommit(ctx, "bump lib", false))
	c := must[*CommitDetail](t)(f.Commit(ctx, "HEAD"))
	if want := []FileChange{{Path: "vendor/lib", Status: KindModified, Submodule: true}}; !reflect.DeepEqual(c.Files, want) {
		t.Errorf("commit files = %+v, want %+v", c.Files, want)
	}
	if c.Additions != 0 || c.Deletions != 0 {
		t.Errorf("commit counts +%d -%d, want none", c.Additions, c.Deletions)
	}
	if s = f.libDiff(DiffRequest{Commit: c.Hash}); s.Old != f.lib[0] || s.New != f.lib[1] || s.Added != 1 {
		t.Errorf("commit diff %+v", s)
	}

	// The commit that added it has no old side, and nothing between.
	s = f.libDiff(DiffRequest{Commit: f.added})
	if s.Old != "" || s.New != f.lib[0] || len(s.Commits) != 0 || s.Missing {
		t.Errorf("adding commit's diff %+v", s)
	}

	// Moved back: the commits it lacks are removed ones.
	f.sub("switch", "-q", "--detach", f.lib[0])
	s = f.libDiff(DiffRequest{Scope: "unstaged"})
	if s.Added != 0 || s.Removed != 1 || !reflect.DeepEqual(subjects(s.Commits), []string{"-lib2"}) {
		t.Errorf("moved back: diff %+v", s)
	}
}

// The user's diff.submodule setting changes what git diff prints for a
// submodule: its commits for log, the diffs of its files for diff. Neither
// has the header that marks the path as a submodule.
func TestSubmoduleDiffFormatConfig(t *testing.T) {
	for _, format := range []string{"log", "diff"} {
		t.Run(format, func(t *testing.T) {
			f := newSubFixture(t)
			f.git("config", "diff.submodule", format)
			f.sub("switch", "-q", "--detach", f.lib[2])
			check := func(scope string, s *SubmoduleDiff) {
				t.Helper()
				if s.Old != f.lib[0] || s.New != f.lib[2] || s.Added != 2 || !reflect.DeepEqual(subjects(s.Commits), []string{"lib3", "lib2"}) {
					t.Errorf("%s: diff %+v", scope, s)
				}
			}

			check("unstaged", f.libDiff(DiffRequest{Scope: "unstaged"}))
			if err := f.Stage(ctx, []string{"vendor/lib"}); err != nil {
				t.Fatal(err)
			}
			check("staged", f.libDiff(DiffRequest{Scope: "staged"}))
			must[string](t)(f.CreateCommit(ctx, "bump lib", false))
			check("commit", f.libDiff(DiffRequest{Commit: "HEAD"}))
		})
	}
}

func TestSubmoduleCommitsMissing(t *testing.T) {
	f := newSubFixture(t)
	f.sub("switch", "-q", "--detach", f.lib[1])
	f.commit("bump lib")

	// A commit the submodule does not have: recorded by hand here, as when
	// someone else's commit moved it and it has not fetched.
	fake := f.git("rev-parse", "HEAD")
	f.git("update-index", "--cacheinfo", "160000,"+fake+",vendor/lib")
	f.git("commit", "-q", "-m", "record a commit lib lacks")
	if s := f.libDiff(DiffRequest{Commit: "HEAD"}); !s.Missing || len(s.Commits) != 0 || s.New != fake {
		t.Errorf("commit lib lacks: diff %+v", s)
	}

	// Not checked out at all. Git run in its empty folder would find the
	// outer repository, which must not be taken for it, even when it has
	// the same commits.
	f.git("submodule", "deinit", "-q", "-f", "vendor/lib")
	f.git("fetch", "-q", f.src, "main:refs/lib-copy")
	if fs := f.libStatus(); fs != nil {
		t.Errorf("a submodule not checked out is listed: %+v", fs)
	}
	if s := f.libDiff(DiffRequest{Commit: "HEAD~1"}); !s.Missing || len(s.Commits) != 0 || s.Added != 0 {
		t.Errorf("not checked out: diff %+v", s)
	}
}

func TestDiscardSubmodule(t *testing.T) {
	f := newSubFixture(t)
	discard := func() error { return f.Discard(ctx, []string{"vendor/lib"}) }

	// On its branch at lib3: back to lib1, detached; the branch stays.
	f.sub("switch", "-q", "main")
	if err := os.WriteFile(filepath.Join(f.dir, "keep.txt"), []byte("k\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := discard(); err != nil {
		t.Fatal(err)
	}
	if head := f.subHead(); head != f.lib[0] {
		t.Errorf("after discard, lib is at %s, want lib1 %s", head, f.lib[0])
	}
	if got := f.sub("rev-parse", "main"); got != f.lib[2] {
		t.Errorf("main moved to %s", got)
	}
	if _, err := os.Stat(filepath.Join(f.dir, "keep.txt")); err != nil {
		t.Errorf("an untracked file inside was not kept: %v", err)
	}
	if fs := f.libStatus(); fs == nil || fs.Submodule.Commit {
		t.Errorf("after discard: status %+v", fs)
	}
	if err := os.Remove(filepath.Join(f.dir, "keep.txt")); err != nil {
		t.Fatal(err)
	}

	// A change in the way of the checkout: git refuses, nothing moves.
	f.sub("switch", "-q", "main")
	if err := os.WriteFile(filepath.Join(f.dir, "a.txt"), []byte("mine\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := discard(); err == nil {
		t.Error("discard went ahead over a change inside the submodule")
	} else if !strings.HasPrefix(err.Error(), "In the submodule vendor/lib:\n") {
		t.Errorf("git's refusal does not say it is about the submodule: %q", err)
	}
	if head := f.subHead(); head != f.lib[2] {
		t.Errorf("a refused discard moved lib to %s", head)
	}
	if got, _ := os.ReadFile(filepath.Join(f.dir, "a.txt")); string(got) != "mine\n" {
		t.Errorf("a refused discard changed a.txt to %q", got)
	}

	// Only changes inside, at the recorded commit: those are the
	// submodule's own to discard.
	f.sub("switch", "-q", "--detach", "--discard-changes", f.lib[0])
	if err := os.WriteFile(filepath.Join(f.dir, "a.txt"), []byte("mine\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := discard(); !errors.Is(err, ErrInvalid) {
		t.Errorf("changes inside only: err = %v", err)
	}
	if got, _ := os.ReadFile(filepath.Join(f.dir, "a.txt")); string(got) != "mine\n" {
		t.Errorf("changes inside were discarded: a.txt = %q", got)
	}
	f.sub("checkout", "-q", "--", "a.txt")

	// A commit no branch holds would be left behind.
	if err := os.WriteFile(filepath.Join(f.dir, "a.txt"), []byte("orphan\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	f.sub("commit", "-q", "-am", "orphan")
	orphan := f.subHead()
	if err := discard(); !errors.Is(err, ErrInvalid) {
		t.Errorf("unreachable commit checked out: err = %v", err)
	}
	if head := f.subHead(); head != orphan {
		t.Errorf("the unreachable commit was left: lib is at %s", head)
	}
	// Held by a branch, it may go.
	f.sub("branch", "keep")
	if err := discard(); err != nil {
		t.Errorf("once a branch holds it: %v", err)
	}

	// Its folder removed: git restore puts it back empty, as a clone that
	// has not initialised it would have it.
	if err := os.RemoveAll(f.dir); err != nil {
		t.Fatal(err)
	}
	if fs := f.libStatus(); fs == nil || fs.Unstaged != KindDeleted {
		t.Fatalf("folder removed: status %+v", fs)
	}
	if err := discard(); err != nil {
		t.Fatal(err)
	}
	if fi, err := os.Stat(f.dir); err != nil || !fi.IsDir() {
		t.Errorf("the folder was not put back: %v", err)
	}
}

func TestSubmoduleLinesRefused(t *testing.T) {
	f := newSubFixture(t)
	f.sub("switch", "-q", "--detach", f.lib[1])
	d := must[*FileDiff](t)(f.Diff(ctx, DiffRequest{Scope: "unstaged", Path: "vendor/lib"}))
	one := Lines{Old: []int{1}, New: []int{1}}
	if err := f.StageLines(ctx, "vendor/lib", d.Version, one); !errors.Is(err, ErrInvalid) {
		t.Errorf("staging lines: err = %v", err)
	}
	if err := f.DiscardLines(ctx, "vendor/lib", d.Version, one); !errors.Is(err, ErrInvalid) {
		t.Errorf("discarding lines: err = %v", err)
	}
	if head := f.subHead(); head != f.lib[1] {
		t.Errorf("lib moved to %s", head)
	}

	f.git("add", "vendor/lib")
	d = must[*FileDiff](t)(f.Diff(ctx, DiffRequest{Scope: "staged", Path: "vendor/lib"}))
	if err := f.UnstageLines(ctx, "vendor/lib", "", d.Version, one); !errors.Is(err, ErrInvalid) {
		t.Errorf("unstaging lines: err = %v", err)
	}
	if got := f.git("rev-parse", ":vendor/lib"); got != f.lib[1] {
		t.Errorf("the index records %s for lib", got)
	}
}

func TestNestedRepository(t *testing.T) {
	r := newTestRepo(t)
	r.write("base.txt", "x\n")
	r.commit("base")
	nested := filepath.Join(r.Path, "tools", "nested")
	if err := os.MkdirAll(nested, 0o755); err != nil {
		t.Fatal(err)
	}
	r.gitIn(nested, "init", "-q", "-b", "main")
	if err := os.WriteFile(filepath.Join(nested, "n.txt"), []byte("n\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	r.gitIn(nested, "add", "n.txt")
	r.gitIn(nested, "commit", "-q", "-m", "n")
	r.write("plain.txt", "p\n")

	st := must[*Status](t)(r.Status(ctx))
	want := []FileStatus{
		{Path: "plain.txt", Unstaged: KindUntracked},
		{Path: "tools/nested", Unstaged: KindUntracked, Nested: true},
	}
	if !reflect.DeepEqual(st.Files, want) {
		t.Errorf("status files =\n %+v\nwant\n %+v", st.Files, want)
	}

	d := must[*FileDiff](t)(r.Diff(ctx, DiffRequest{Scope: "unstaged", Path: "tools/nested"}))
	if !d.Nested || d.Submodule != nil || len(d.Hunks) != 0 {
		t.Errorf("diff = %+v", d)
	}
	if err := r.StageLines(ctx, "tools/nested", "x", Lines{New: []int{1}}); !errors.Is(err, ErrInvalid) {
		t.Errorf("staging lines: err = %v", err)
	}

	// Staged, it would be recorded as a submodule nobody can fetch.
	if err := r.Stage(ctx, []string{"tools/nested"}); !errors.Is(err, ErrInvalid) {
		t.Errorf("stage: err = %v", err)
	}
	if err := r.StageAll(ctx); err != nil {
		t.Fatal(err)
	}
	if got := r.git("ls-files", "--stage", "--", "plain.txt", "tools"); got == "" || r.git("ls-files", "--", "tools") != "" {
		t.Errorf("after stage all, the index has %q", got)
	}

	// Discarding would delete a whole repository.
	if err := r.Discard(ctx, []string{"tools/nested"}); !errors.Is(err, ErrInvalid) {
		t.Errorf("discard: err = %v", err)
	}
	if _, err := os.Stat(filepath.Join(nested, "n.txt")); err != nil {
		t.Errorf("the nested repository was touched: %v", err)
	}
}
