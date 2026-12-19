package git

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"testing"
)

// testRepo is a scratch repository driven both through the package under
// test and through plain git, to check one against the other.
type testRepo struct {
	*Repo
	t *testing.T
}

func newTestRepo(t *testing.T) *testRepo {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
	// Keep the developer's own git configuration out of the tests.
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_AUTHOR_NAME", "Test Author")
	t.Setenv("GIT_AUTHOR_EMAIL", "author@example.com")
	t.Setenv("GIT_COMMITTER_NAME", "Test Author")
	t.Setenv("GIT_COMMITTER_EMAIL", "author@example.com")

	dir := t.TempDir()
	tr := &testRepo{t: t}
	tr.gitIn(dir, "init", "-q", "-b", "main")
	repo, err := Open(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	tr.Repo = repo
	return tr
}

func (tr *testRepo) gitIn(dir string, args ...string) string {
	tr.t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	out, err := cmd.CombinedOutput()
	if err != nil {
		tr.t.Fatalf("git %s: %v\n%s", strings.Join(args, " "), err, out)
	}
	return strings.TrimSpace(string(out))
}

func (tr *testRepo) git(args ...string) string {
	tr.t.Helper()
	return tr.gitIn(tr.Path, args...)
}

func (tr *testRepo) write(name, content string) {
	tr.t.Helper()
	full := filepath.Join(tr.Path, name)
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		tr.t.Fatal(err)
	}
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		tr.t.Fatal(err)
	}
}

func (tr *testRepo) commit(msg string) string {
	tr.t.Helper()
	tr.git("add", "-A")
	tr.git("commit", "-q", "--allow-empty", "-m", msg)
	return tr.git("rev-parse", "HEAD")
}

func must[T any](t *testing.T) func(T, error) T {
	return func(v T, err error) T {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
}

var ctx = context.Background()

func TestEmptyRepository(t *testing.T) {
	r := newTestRepo(t)
	st := must[*Status](t)(r.Status(ctx))
	if st.Head != "" || st.Branch != "main" || len(st.Files) != 0 {
		t.Errorf("status = %+v", st)
	}
	if commits := must[[]Commit](t)(r.Log(ctx, LogOptions{})); len(commits) != 0 {
		t.Errorf("log of an empty repository = %+v", commits)
	}
	refs := must[*Refs](t)(r.Refs(ctx))
	if refs.Head != "" || len(refs.Branches) != 0 {
		t.Errorf("refs = %+v", refs)
	}

	// The first commit can be made from here.
	r.write("a.txt", "one\n")
	if err := r.StageAll(ctx); err != nil {
		t.Fatal(err)
	}
	if err := r.Unstage(ctx, []string{"a.txt"}); err != nil {
		t.Fatalf("unstage before the first commit: %v", err)
	}
	if got := r.git("status", "--porcelain"); got != "?? a.txt" {
		t.Errorf("after unstage: %q", got)
	}
	if err := r.StageAll(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := r.CreateCommit(ctx, "First", false); err != nil {
		t.Fatal(err)
	}
	if got := r.git("log", "--format=%s"); got != "First" {
		t.Errorf("log = %q", got)
	}
}

func TestStatusAndStaging(t *testing.T) {
	r := newTestRepo(t)
	r.write("tracked.txt", "one\n")
	r.write("gone.txt", "bye\n")
	r.commit("base")

	r.write("tracked.txt", "one\ntwo\n")
	r.write("new file.txt", "fresh\n")
	if err := os.Remove(filepath.Join(r.Path, "gone.txt")); err != nil {
		t.Fatal(err)
	}

	byPath := func() map[string]FileStatus {
		m := map[string]FileStatus{}
		for _, f := range must[*Status](t)(r.Status(ctx)).Files {
			m[f.Path] = f
		}
		return m
	}
	files := byPath()
	if files["tracked.txt"].Unstaged != "modified" || files["new file.txt"].Unstaged != "untracked" || files["gone.txt"].Unstaged != "deleted" {
		t.Fatalf("status = %+v", files)
	}

	if err := r.Stage(ctx, []string{"tracked.txt", "new file.txt", "gone.txt"}); err != nil {
		t.Fatal(err)
	}
	files = byPath()
	if files["tracked.txt"].Staged != "modified" || files["new file.txt"].Staged != "added" || files["gone.txt"].Staged != "deleted" {
		t.Fatalf("after staging = %+v", files)
	}

	if err := r.Unstage(ctx, []string{"new file.txt"}); err != nil {
		t.Fatal(err)
	}
	if f := byPath()["new file.txt"]; f.Staged != "" || f.Unstaged != "untracked" {
		t.Errorf("after unstaging = %+v", f)
	}

	if err := r.UnstageAll(ctx); err != nil {
		t.Fatal(err)
	}
	// Discard restores tracked files and deletes untracked ones.
	if err := r.Discard(ctx, []string{"tracked.txt", "new file.txt", "gone.txt"}); err != nil {
		t.Fatal(err)
	}
	if got := r.git("status", "--porcelain"); got != "" {
		t.Errorf("after discard: %q", got)
	}
}

// A file added with git add -N has no staged content to go back to:
// discarding it deletes it and its index entry, as for an untracked file. A
// file staged empty does have some, and goes back to it.
func TestDiscardIntentToAdd(t *testing.T) {
	r := newTestRepo(t)
	r.write("base.txt", "x\n")
	r.commit("base")
	r.write("intent.txt", "one\n")
	r.git("add", "-N", "intent.txt")
	r.write("empty.txt", "")
	r.git("add", "empty.txt")
	r.write("empty.txt", "filled\n")

	if err := r.Discard(ctx, []string{"intent.txt", "empty.txt"}); err != nil {
		t.Fatal(err)
	}
	if _, ok := r.file("intent.txt"); ok {
		t.Error("the intent-to-add file is still there")
	}
	if got, ok := r.file("empty.txt"); !ok || got != "" {
		t.Errorf("empty.txt = %q (present %v), want it back to empty", got, ok)
	}
	if got := r.git("status", "--porcelain"); got != "A  empty.txt" {
		t.Errorf("after discard: %q", got)
	}
}

// A file with conflicts has no one version to go back to. Discarding it is
// refused in git's place, and before anything else asked for is discarded.
func TestDiscardConflict(t *testing.T) {
	r := newTestRepo(t)
	r.write("a.txt", "base\n")
	r.write("b.txt", "base\n")
	r.commit("base")
	r.git("switch", "-q", "-c", "side")
	r.write("a.txt", "side\n")
	r.commit("side change")
	r.git("switch", "-q", "main")
	r.write("a.txt", "main\n")
	r.commit("main change")
	if _, err := r.Merge(ctx, "side"); err == nil {
		t.Fatal("the merge did not stop on a conflict")
	}
	r.write("b.txt", "edited\n")

	err := r.Discard(ctx, []string{"b.txt", "a.txt"})
	if !errors.Is(err, ErrInvalid) || !strings.Contains(err.Error(), "a.txt has conflicts") {
		t.Fatalf("err = %v, want a refusal naming a.txt", err)
	}
	if got, _ := r.file("b.txt"); got != "edited\n" {
		t.Errorf("b.txt = %q, want it left as it was", got)
	}
}

func TestPathChunks(t *testing.T) {
	if got := pathChunks(nil); len(got) != 0 {
		t.Errorf("no paths = %q, want no chunks", got)
	}
	// One path longer than a chunk still goes, alone.
	long := strings.Repeat("x", maxPathBytes+1)
	if got := pathChunks([]string{"a", long, "b"}); len(got) != 3 {
		t.Errorf("around an overlong path: %d chunks, want 3", len(got))
	}
	var paths []string
	for i := range 2000 {
		paths = append(paths, fmt.Sprintf("some/folder/file-%04d.txt", i))
	}
	chunks := pathChunks(paths)
	if len(chunks) < 2 {
		t.Fatalf("%d chunks, want the list split", len(chunks))
	}
	var joined []string
	for _, c := range chunks {
		size := 0
		for _, p := range c {
			size += len(p) + 3
		}
		if size > maxPathBytes {
			t.Errorf("chunk of %d paths takes %d bytes, over %d", len(c), size, maxPathBytes)
		}
		joined = append(joined, c...)
	}
	if !slices.Equal(joined, paths) {
		t.Error("the chunks do not add up to the paths, in order")
	}
}

// Discarding more paths than fit on one command line runs git on them a
// run at a time, and takes back every one.
func TestDiscardManyPaths(t *testing.T) {
	r := newTestRepo(t)
	name := func(kind string, i int) string {
		return fmt.Sprintf("a-folder-with-a-rather-long-name/%s-file-with-a-long-name-%04d.txt", kind, i)
	}
	const n = 300
	for i := range n {
		r.write(name("tracked", i), "one\n")
	}
	r.commit("base")
	var paths []string
	for i := range n {
		r.write(name("tracked", i), "two\n")
		r.write(name("untracked", i), "new\n")
		paths = append(paths, name("tracked", i), name("untracked", i))
	}
	r.write("intent.txt", "one\n")
	r.git("add", "-N", "intent.txt")
	paths = append(paths, "intent.txt")
	if len(pathChunks(paths)) < 2 {
		t.Fatal("the paths fit on one command line; make them longer or more")
	}

	if err := r.Discard(ctx, paths); err != nil {
		t.Fatal(err)
	}
	if got := r.git("status", "--porcelain", "--untracked-files=all"); got != "" {
		t.Errorf("after discard: %q", got)
	}
}

func TestStatusNoticesRefChanges(t *testing.T) {
	r := newTestRepo(t)
	r.write("a.txt", "one\n")
	r.commit("base")
	before := must[*Status](t)(r.Status(ctx)).RefsHash
	if again := must[*Status](t)(r.Status(ctx)).RefsHash; again != before {
		t.Error("RefsHash changed without any ref moving")
	}
	r.git("branch", "topic")
	if after := must[*Status](t)(r.Status(ctx)).RefsHash; after == before {
		t.Error("RefsHash did not change when a branch was created")
	}
}

func TestLogRefsAndCommit(t *testing.T) {
	r := newTestRepo(t)
	r.write("a.txt", "one\n")
	base := r.commit("base")
	r.git("tag", "v1")

	r.git("switch", "-q", "-c", "topic")
	r.write("b.txt", "topic\n")
	r.git("mv", "a.txt", "renamed.txt")
	topic := r.commit("topic work\n\nBody line one.\nBody line two.")

	r.git("switch", "-q", "main")
	r.write("c.txt", "main\n")
	r.commit("main work")
	r.git("merge", "-q", "--no-ff", "-m", "Merge topic", "topic")
	merge := r.git("rev-parse", "HEAD")

	commits := must[[]Commit](t)(r.Log(ctx, LogOptions{}))
	if len(commits) != 4 {
		t.Fatalf("log has %d commits, want 4", len(commits))
	}
	if c := commits[0]; c.Hash != merge || len(c.Parents) != 2 || !c.Head || c.Subject != "Merge topic" {
		t.Errorf("newest commit = %+v", c)
	}
	var headRef *Ref
	for i, ref := range commits[0].Refs {
		if ref.Type == "head" && ref.Name == "main" {
			headRef = &commits[0].Refs[i]
		}
	}
	if headRef == nil || !headRef.Current {
		t.Errorf("main not marked current: %+v", commits[0].Refs)
	}
	last := commits[len(commits)-1]
	if last.Hash != base || len(last.Refs) != 1 || last.Refs[0] != (Ref{Name: "v1", Type: "tag"}) {
		t.Errorf("root commit = %+v", last)
	}

	// Paging and branch filtering.
	if page := must[[]Commit](t)(r.Log(ctx, LogOptions{Limit: 2, Skip: 3})); len(page) != 1 || page[0].Hash != base {
		t.Errorf("page = %+v", page)
	}
	only := must[[]Commit](t)(r.Log(ctx, LogOptions{View: GraphView{
		Scope: ScopeLocal, Hide: []string{"main"}, Show: []string{"refs/heads/vanished"},
	}}))
	if len(only) != 2 || only[0].Hash != topic {
		t.Errorf("filtered log = %+v", only)
	}
	if _, err := r.Log(ctx, LogOptions{View: GraphView{Show: []string{"--all"}}}); !errors.Is(err, ErrInvalid) {
		t.Errorf("option smuggled as a ref: err = %v", err)
	}

	refs := must[*Refs](t)(r.Refs(ctx))
	if refs.Head != merge || refs.DefaultBranch != "main" || len(refs.Branches) != 2 || len(refs.Tags) != 1 {
		t.Fatalf("refs = %+v", refs)
	}
	for _, b := range refs.Branches {
		switch b.Name {
		case "main":
			if !b.Current || b.Merged {
				t.Errorf("main = %+v", b)
			}
		case "topic":
			if b.Current || !b.Merged || b.Hash != topic {
				t.Errorf("topic = %+v", b)
			}
		}
	}

	d := must[*CommitDetail](t)(r.Commit(ctx, topic))
	if d.Subject != "topic work" || d.Body != "Body line one.\nBody line two." || d.Author != "Test Author" {
		t.Errorf("detail = %+v", d)
	}
	if len(d.Files) != 2 || d.Additions != 1 {
		t.Fatalf("files = %+v", d.Files)
	}
	for _, f := range d.Files {
		switch f.Path {
		case "b.txt":
			if f.Status != "added" || f.Additions != 1 {
				t.Errorf("b.txt = %+v", f)
			}
		case "renamed.txt":
			if f.Status != "renamed" || f.OldPath != "a.txt" {
				t.Errorf("renamed.txt = %+v", f)
			}
		default:
			t.Errorf("unexpected file %+v", f)
		}
	}

	// A merge is shown against its first parent: what it brought in.
	md := must[*CommitDetail](t)(r.Commit(ctx, merge))
	if len(md.Files) != 2 {
		t.Errorf("merge files = %+v", md.Files)
	}
	// The root commit is shown against the empty tree.
	rd := must[*CommitDetail](t)(r.Commit(ctx, base))
	if len(rd.Files) != 1 || rd.Files[0].Status != "added" {
		t.Errorf("root files = %+v", rd.Files)
	}

	branches := must[[]string](t)(r.Containing(ctx, topic))
	if strings.Join(branches, ",") != "main,topic" {
		t.Errorf("containing = %v", branches)
	}
}

func TestGraphView(t *testing.T) {
	r := newTestRepo(t)
	r.commit("base")
	origin := t.TempDir()
	r.gitIn(origin, "init", "-q", "--bare", "-b", "main")
	r.git("remote", "add", "origin", origin)
	r.git("push", "-q", "-u", "origin", "main")

	// topic tracks origin/topic, which has a commit topic has not fetched.
	r.git("switch", "-q", "-c", "topic")
	r.commit("topic work")
	r.git("push", "-q", "-u", "origin", "topic")
	other := t.TempDir()
	r.gitIn(other, "clone", "-q", origin, ".")
	r.gitIn(other, "switch", "-q", "topic")
	r.gitIn(other, "commit", "-q", "--allow-empty", "-m", "their topic work")
	r.gitIn(other, "push", "-q", "origin", "topic")
	// theirs exists only on the remote.
	r.gitIn(other, "switch", "-q", "-c", "theirs", "main")
	r.gitIn(other, "commit", "-q", "--allow-empty", "-m", "their branch")
	r.gitIn(other, "push", "-q", "origin", "theirs")
	r.git("fetch", "-q", "origin")
	theirs := r.git("rev-parse", "origin/theirs")

	// A tag on a commit no branch has.
	r.git("switch", "-q", "--detach", "main")
	r.commit("tagged only")
	r.git("tag", "v1")
	r.git("switch", "-q", "main")
	r.commit("main work")
	// also-main tracks what main does; local-only tracks nothing.
	r.git("branch", "-q", "--track", "also-main", "origin/main")
	r.git("branch", "-q", "--no-track", "local-only")

	subjects := func(v GraphView) string {
		t.Helper()
		var s []string
		for _, c := range must[[]Commit](t)(r.Log(ctx, LogOptions{View: v})) {
			s = append(s, c.Subject)
		}
		sort.Strings(s)
		return strings.Join(s, ", ")
	}
	for _, tc := range []struct {
		name string
		view GraphView
		want string
	}{
		{"all", GraphView{}, "base, main work, tagged only, their branch, their topic work, topic work"},
		{"auto in a small repository", GraphView{Scope: ScopeAuto}, "base, main work, tagged only, their branch, their topic work, topic work"},
		{"local and what it tracks", GraphView{Scope: ScopeLocal}, "base, main work, their topic work, topic work"},
		{"local, one hidden with its upstream", GraphView{Scope: ScopeLocal, Hide: []string{"refs/heads/topic"}}, "base, main work"},
		{"local, a hidden branch by its bare name", GraphView{Scope: ScopeLocal, Hide: []string{"topic"}}, "base, main work"},
		{"local but an upstream", GraphView{Scope: ScopeLocal, Hide: []string{"refs/remotes/origin/topic"}}, "base, main work, topic work"},
		{"all but a hidden branch", GraphView{Hide: []string{"refs/heads/topic"}}, "base, main work, tagged only, their branch"},
		{"all but a remote branch and a tag", GraphView{Hide: []string{"refs/remotes/origin/theirs", "refs/tags/v1"}}, "base, main work, their topic work, topic work"},
		{"all, a hidden ref added back", GraphView{Hide: []string{"refs/tags/v1"}, Show: []string{"refs/tags/v1"}}, "base, main work, tagged only, their branch, their topic work, topic work"},
		{"current", GraphView{Scope: ScopeCurrent, Hide: []string{"main"}}, "base, main work"},
		{"current and a remote branch", GraphView{Scope: ScopeCurrent, Show: []string{"refs/remotes/origin/theirs"}}, "base, main work, their branch"},
		{"local and a tag", GraphView{Scope: ScopeLocal, Hide: []string{"topic"}, Show: []string{"refs/tags/v1"}}, "base, main work, tagged only"},
	} {
		if got := subjects(tc.view); got != tc.want {
			t.Errorf("%s: log = %s, want %s", tc.name, got, tc.want)
		}
	}
	if _, err := r.Log(ctx, LogOptions{View: GraphView{Scope: "everything"}}); !errors.Is(err, ErrInvalid) {
		t.Errorf("bad scope: err = %v", err)
	}
	checkGraphViewCases(t, r)

	for _, tc := range []struct {
		view GraphView
		want bool
	}{
		{GraphView{}, true},
		{GraphView{Scope: ScopeLocal}, false},
		{GraphView{Scope: ScopeLocal, Show: []string{"refs/remotes/origin/theirs"}}, true},
	} {
		if got := must[bool](t)(r.InGraph(ctx, theirs, tc.view)); got != tc.want {
			t.Errorf("InGraph(theirs, %+v) = %v, want %v", tc.view, got, tc.want)
		}
	}
	if _, err := r.InGraph(ctx, "--all", GraphView{}); !errors.Is(err, ErrInvalid) {
		t.Errorf("option as a revision: err = %v", err)
	}

	// A detached HEAD is followed in every scope.
	r.git("switch", "-q", "--detach", "v1")
	if got := subjects(GraphView{Scope: ScopeCurrent}); got != "base, tagged only" {
		t.Errorf("detached, current: log = %s", got)
	}
	if got := subjects(GraphView{Scope: ScopeLocal, Hide: []string{"topic"}}); got != "base, main work, tagged only" {
		t.Errorf("detached, local: log = %s", got)
	}
	r.git("switch", "-q", "main")

	// With many branches the graph starts out on local ones.
	if s := must[*Refs](t)(r.Refs(ctx)).DefaultScope; s != ScopeAll {
		t.Errorf("default scope with few branches = %q", s)
	}
	for i := range manyBranches {
		r.git("update-ref", fmt.Sprintf("refs/remotes/origin/many-%d", i), theirs)
	}
	if s := must[*Refs](t)(r.Refs(ctx)).DefaultScope; s != ScopeLocal {
		t.Errorf("default scope with many branches = %q", s)
	}
	if got := subjects(GraphView{Scope: ScopeAuto}); got != "base, main work, their topic work, topic work" {
		t.Errorf("auto in a big repository: log = %s", got)
	}
}

// graphViewCases is followed.cases.json: views and the refs they follow, on
// which the browser's followedRefs is tested too, so that the two agree.
type graphViewCases struct {
	Branches []struct {
		Name     string `json:"name"`
		Upstream string `json:"upstream"`
		Current  bool   `json:"current"`
	} `json:"branches"`
	Remotes map[string][]string `json:"remotes"`
	Tags    []string            `json:"tags"`
	Cases   []struct {
		Name    string   `json:"name"`
		Scope   string   `json:"scope"`
		Hide    []string `json:"hide"`
		Show    []string `json:"show"`
		Follows []string `json:"follows"`
	} `json:"cases"`
}

// checkGraphViewCases checks that TestGraphView's repository has the refs
// the shared cases describe, then the refs logRevs follows in each case.
func checkGraphViewCases(t *testing.T, r *testRepo) {
	t.Helper()
	var shared graphViewCases
	if err := json.Unmarshal(must[[]byte](t)(os.ReadFile("../../web/src/lib/followed.cases.json")), &shared); err != nil {
		t.Fatal(err)
	}
	refs := must[[]graphRef](t)(r.graphRefs(ctx))
	var want, got, all []string
	for _, b := range shared.Branches {
		upstream := ""
		if b.Upstream != "" {
			upstream = "refs/remotes/" + b.Upstream
		}
		want = append(want, fmt.Sprintf("refs/heads/%s %s %v", b.Name, upstream, b.Current))
	}
	for remote, branches := range shared.Remotes {
		for _, b := range branches {
			want = append(want, fmt.Sprintf("refs/remotes/%s/%s  false", remote, b))
		}
	}
	for _, tag := range shared.Tags {
		want = append(want, fmt.Sprintf("refs/tags/%s  false", tag))
	}
	for _, ref := range refs {
		got = append(got, fmt.Sprintf("%s %s %v", ref.name, ref.upstream, ref.current))
		all = append(all, ref.name)
	}
	slices.Sort(want)
	slices.Sort(got)
	if !slices.Equal(got, want) {
		t.Fatalf("the repository's refs are\n%s\nfollowed.cases.json has\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}

	for _, tc := range shared.Cases {
		revs := must[revisions](t)(r.logRevs(ctx, GraphView{Scope: tc.Scope, Hide: tc.Hide, Show: tc.Show}))
		followed := revs.refs
		if len(revs.opts) > 0 {
			// Every branch, remote branch and tag, by option.
			followed = all
		}
		followed = slices.Sorted(slices.Values(followed))
		if !slices.Equal(followed, slices.Sorted(slices.Values(tc.Follows))) {
			t.Errorf("%s: follows %q, want %q", tc.Name, followed, tc.Follows)
		}
	}
}

// A view that names its refs one by one can name more than fit on a command
// line: here, every tag of all branches but a hidden one.
func TestGraphViewManyRefs(t *testing.T) {
	r := newTestRepo(t)
	r.commit("base")
	r.git("switch", "-q", "-c", "topic")
	r.commit("topic work")
	r.git("switch", "-q", "--detach", "main")
	tagged := r.commit("tagged only")
	r.git("switch", "-q", "main")
	r.commit("main work")

	// About 3 MB of ref names, past Linux's usual 2 MB for a command line.
	packed := r.git("rev-parse", "--git-path", "packed-refs")
	if !filepath.IsAbs(packed) {
		packed = filepath.Join(r.Path, packed)
	}
	if _, err := os.Stat(packed); err == nil {
		t.Fatal("packed-refs exists already")
	}
	var b strings.Builder
	b.WriteString("# pack-refs with: peeled\n")
	// Each part of a name stays short enough to be a file name, which git
	// looks for before reading packed-refs.
	long := strings.Repeat(strings.Repeat("t", 99)+"/", 5)
	for i := range 6000 {
		fmt.Fprintf(&b, "%s refs/tags/%s%d\n", tagged, long, i)
	}
	if err := os.WriteFile(packed, []byte(b.String()), 0o644); err != nil {
		t.Fatal(err)
	}

	view := GraphView{Hide: []string{"topic"}}
	var subjects []string
	for _, c := range must[[]Commit](t)(r.Log(ctx, LogOptions{View: view})) {
		subjects = append(subjects, c.Subject)
	}
	sort.Strings(subjects)
	if got := strings.Join(subjects, ", "); got != "base, main work, tagged only" {
		t.Errorf("log = %s", got)
	}
	if found := must[[]Commit](t)(r.Log(ctx, LogOptions{View: view, Query: "tagged"})); len(found) != 1 || found[0].Hash != tagged {
		t.Errorf("search = %+v", found)
	}
	if !must[bool](t)(r.InGraph(ctx, tagged, view)) {
		t.Error("InGraph(tagged) = false")
	}
	if must[bool](t)(r.InGraph(ctx, r.git("rev-parse", "topic"), view)) {
		t.Error("InGraph(topic) = true")
	}
}

func TestSearch(t *testing.T) {
	r := newTestRepo(t)
	r.write("docs/guide.md", "x\n")
	r.commit("Write the guide")
	r.write("src/parser.go", "x\n")
	parser := r.commit("Add tokenizer")
	r.write("README.md", "x\n")
	r.commit("Describe the project")

	subjects := func(o LogOptions) string {
		var s []string
		for _, c := range must[[]Commit](t)(r.Log(ctx, o)) {
			s = append(s, c.Subject)
		}
		return strings.Join(s, "|")
	}
	if got := subjects(LogOptions{Query: "GUIDE"}); got != "Write the guide" {
		t.Errorf("by subject and path, case-insensitively: %q", got)
	}
	if got := subjects(LogOptions{Query: "parser"}); got != "Add tokenizer" {
		t.Errorf("by path: %q", got)
	}
	if got := subjects(LogOptions{Query: "parser", SkipPaths: true}); got != "" {
		t.Errorf("paths skipped: %q", got)
	}
	if got := subjects(LogOptions{Query: parser[:8]}); got != "Add tokenizer" {
		t.Errorf("by hash prefix: %q", got)
	}
	if got := subjects(LogOptions{Query: "test author"}); strings.Count(got, "|") != 2 {
		t.Errorf("by author: %q", got)
	}
	if got := subjects(LogOptions{Query: "test author", Limit: 2}); got != "Describe the project|Add tokenizer" {
		t.Errorf("limit keeps the newest: %q", got)
	}
	// Glob characters in a query are literal.
	if got := subjects(LogOptions{Query: "*"}); got != "" {
		t.Errorf("star matched %q", got)
	}
}

func TestDiff(t *testing.T) {
	r := newTestRepo(t)
	var body strings.Builder
	for i := 1; i <= 30; i++ {
		body.WriteString("line\n")
	}
	r.write("f.txt", body.String())
	r.write("bin.dat", "\x00\x01\x02")
	base := r.commit("base")

	r.write("f.txt", strings.Replace(body.String(), "line\n", "first\n", 1))
	r.write("bin.dat", "\x00\x01\x03")
	change := r.commit("change")

	d := must[*FileDiff](t)(r.Diff(ctx, DiffRequest{Commit: change, Path: "f.txt"}))
	if d.Additions != 1 || d.Deletions != 1 || len(d.Hunks) != 1 || d.NewTotal != 30 {
		t.Errorf("commit diff = %+v", d)
	}
	if h := d.Hunks[0]; h.OldStart != 1 || len(h.Lines) != 5 {
		t.Errorf("hunk has %d lines from %d, want 5 from 1", len(h.Lines), h.OldStart)
	}
	full := must[*FileDiff](t)(r.Diff(ctx, DiffRequest{Commit: change, Path: "f.txt", Context: -1}))
	if len(full.Hunks) != 1 || len(full.Hunks[0].Lines) != 31 {
		t.Errorf("whole-file diff has %d lines, want 31", len(full.Hunks[0].Lines))
	}
	if b := must[*FileDiff](t)(r.Diff(ctx, DiffRequest{Commit: change, Path: "bin.dat"})); !b.Binary {
		t.Errorf("binary diff = %+v", b)
	}
	if root := must[*FileDiff](t)(r.Diff(ctx, DiffRequest{Commit: base, Path: "f.txt"})); root.Status != "added" || root.Additions != 30 {
		t.Errorf("root commit diff = %+v", root)
	}

	// Working copy: staged, unstaged and untracked each compare differently.
	r.write("f.txt", "first\nstaged\n")
	r.git("add", "f.txt")
	r.write("f.txt", "first\nstaged\nunstaged\n")
	r.write("untracked.txt", "a\nb\n")

	staged := must[*FileDiff](t)(r.Diff(ctx, DiffRequest{Scope: "staged", Path: "f.txt"}))
	if staged.Additions != 1 || staged.Deletions != 29 || staged.NewTotal != 2 {
		t.Errorf("staged diff = +%d -%d total %d", staged.Additions, staged.Deletions, staged.NewTotal)
	}
	unstaged := must[*FileDiff](t)(r.Diff(ctx, DiffRequest{Scope: "unstaged", Path: "f.txt"}))
	if unstaged.Additions != 1 || unstaged.Deletions != 0 || unstaged.NewTotal != 3 {
		t.Errorf("unstaged diff = +%d -%d total %d", unstaged.Additions, unstaged.Deletions, unstaged.NewTotal)
	}
	untracked := must[*FileDiff](t)(r.Diff(ctx, DiffRequest{Scope: "unstaged", Path: "untracked.txt"}))
	if untracked.Status != "added" || untracked.Additions != 2 {
		t.Errorf("untracked diff = %+v", untracked)
	}

	// Whitespace-only changes disappear when asked.
	r.git("add", "-A")
	r.commit("wip")
	r.write("f.txt", "first\n  staged\nunstaged\n")
	if ws := must[*FileDiff](t)(r.Diff(ctx, DiffRequest{Scope: "unstaged", Path: "f.txt", IgnoreWhitespace: true})); len(ws.Hunks) != 0 {
		t.Errorf("whitespace change still shown: %+v", ws.Hunks)
	}
}

func TestDiffStaysInsideRepository(t *testing.T) {
	r := newTestRepo(t)
	r.write("a.txt", "x\n")
	r.commit("base")
	outside := filepath.Join(filepath.Dir(r.Path), "secret.txt")
	if err := os.WriteFile(outside, []byte("secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{outside, "../secret.txt", "a/../../secret.txt"} {
		if _, err := r.Diff(ctx, DiffRequest{Scope: "unstaged", Path: p}); !errors.Is(err, ErrInvalid) {
			t.Errorf("Diff(%q) err = %v, want ErrInvalid", p, err)
		}
		if err := r.Discard(ctx, []string{p}); !errors.Is(err, ErrInvalid) {
			t.Errorf("Discard(%q) err = %v, want ErrInvalid", p, err)
		}
	}
	if _, err := os.Stat(outside); err != nil {
		t.Errorf("file outside the repository was touched: %v", err)
	}
}

func TestBranchesAndCheckout(t *testing.T) {
	r := newTestRepo(t)
	r.write("a.txt", "x\n")
	base := r.commit("base")
	r.write("a.txt", "y\n")
	second := r.commit("second")

	if _, err := r.CreateBranch(ctx, "feature/one", base, true); err != nil {
		t.Fatal(err)
	}
	if got := r.git("branch", "--show-current"); got != "feature/one" {
		t.Errorf("current branch = %q", got)
	}
	if got := r.git("rev-parse", "HEAD"); got != base {
		t.Errorf("branch started at %s, want %s", got, base)
	}
	for _, bad := range []string{"bad..name", "-x", "has space", ""} {
		if _, err := r.CreateBranch(ctx, bad, "", false); !errors.Is(err, ErrInvalid) {
			t.Errorf("CreateBranch(%q) err = %v, want ErrInvalid", bad, err)
		}
	}

	if _, err := r.Checkout(ctx, "main", "branch"); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Checkout(ctx, base, "commit"); err != nil {
		t.Fatal(err)
	}
	if st := must[*Status](t)(r.Status(ctx)); !st.Detached || st.Head != base {
		t.Errorf("detached status = %+v", st)
	}
	if _, err := r.Checkout(ctx, "main", "branch"); err != nil {
		t.Fatal(err)
	}

	// An unmerged branch needs force; git's refusal comes back as *Error.
	r.git("switch", "-q", "feature/one")
	r.write("b.txt", "z\n")
	r.commit("unmerged work")
	r.git("switch", "-q", "main")
	var ge *Error
	if _, err := r.DeleteBranch(ctx, "feature/one", false); !errors.As(err, &ge) || ge.Code != CodeBranchNotMerged {
		t.Errorf("deleting an unmerged branch: err = %v (%+v), want *Error with %s", err, ge, CodeBranchNotMerged)
	}
	// Refusing to delete the current branch has nothing to do with merging.
	ge = nil
	if _, err := r.DeleteBranch(ctx, "main", false); !errors.As(err, &ge) || ge.Code != "" {
		t.Errorf("deleting the current branch: err = %v (%+v), want *Error without a code", err, ge)
	}
	if _, err := r.DeleteBranch(ctx, "feature/one", true); err != nil {
		t.Fatal(err)
	}
	// A branch with an upstream must be merged into that, not into HEAD.
	r.git("branch", "old", base)
	r.git("branch", "--track", "follows-old", "old")
	r.git("branch", "--force", "follows-old", "main")
	ge = nil
	if _, err := r.DeleteBranch(ctx, "follows-old", false); !errors.As(err, &ge) || ge.Code != CodeBranchNotMerged {
		t.Errorf("deleting a branch ahead of its upstream: err = %v (%+v), want *Error with %s", err, ge, CodeBranchNotMerged)
	}
	// A checked-out branch can't be deleted at all, so being ahead of its
	// upstream must not earn the code: here or in another worktree.
	r.git("branch", "--set-upstream-to=old", "main")
	ge = nil
	if _, err := r.DeleteBranch(ctx, "main", false); !errors.As(err, &ge) || ge.Code != "" {
		t.Errorf("deleting the current branch ahead of its upstream: err = %v (%+v), want *Error without a code", err, ge)
	}
	r.git("branch", "--unset-upstream", "main")
	wt := filepath.Join(t.TempDir(), "wt")
	r.git("worktree", "add", "-q", wt, "follows-old")
	ge = nil
	if _, err := r.DeleteBranch(ctx, "follows-old", false); !errors.As(err, &ge) || ge.Code != "" {
		t.Errorf("deleting a branch checked out in another worktree: err = %v (%+v), want *Error without a code", err, ge)
	}
	r.git("worktree", "remove", "--force", wt)
	for _, b := range []string{"follows-old", "old"} {
		if _, err := r.DeleteBranch(ctx, b, true); err != nil {
			t.Fatal(err)
		}
	}

	if _, err := r.Reset(ctx, base, "hard"); err != nil {
		t.Fatal(err)
	}
	if got := r.git("rev-parse", "HEAD"); got != base {
		t.Errorf("after reset HEAD = %s", got)
	}
	if _, err := r.Reset(ctx, second, "sideways"); !errors.Is(err, ErrInvalid) {
		t.Errorf("bad reset mode: err = %v", err)
	}

	if _, err := r.CreateTag(ctx, "v2", second); err != nil {
		t.Fatal(err)
	}
	if got := r.git("rev-parse", "v2"); got != second {
		t.Errorf("tag points at %s", got)
	}
	if _, err := r.DeleteTag(ctx, "v2"); err != nil {
		t.Fatal(err)
	}
}

func TestRemoteTrackingAndPush(t *testing.T) {
	r := newTestRepo(t)
	origin := t.TempDir()
	r.gitIn(origin, "init", "-q", "--bare", "-b", "main")
	r.write("a.txt", "x\n")
	r.commit("base")
	r.git("remote", "add", "origin", origin)

	// The first push publishes the branch and sets its upstream.
	if _, err := r.Push(ctx, false); err != nil {
		t.Fatal(err)
	}
	if st := must[*Status](t)(r.Status(ctx)); st.Upstream != "origin/main" || st.Ahead != 0 {
		t.Errorf("after first push: %+v", st)
	}

	r.write("a.txt", "y\n")
	r.commit("ahead")
	if st := must[*Status](t)(r.Status(ctx)); st.Ahead != 1 {
		t.Errorf("ahead = %d, want 1", st.Ahead)
	}
	if _, err := r.Push(ctx, false); err != nil {
		t.Fatal(err)
	}

	// Someone else pushes a branch; fetch brings it in and checkout tracks it.
	other := t.TempDir()
	r.gitIn(other, "clone", "-q", origin, ".")
	r.gitIn(other, "switch", "-q", "-c", "theirs")
	r.gitIn(other, "commit", "-q", "--allow-empty", "-m", "their work")
	r.gitIn(other, "push", "-q", "origin", "theirs")

	if _, err := r.Fetch(ctx); err != nil {
		t.Fatal(err)
	}
	refs := must[*Refs](t)(r.Refs(ctx))
	if len(refs.Remotes) != 1 || len(refs.Remotes[0].Branches) != 2 {
		t.Fatalf("remotes = %+v", refs.Remotes)
	}
	if st := must[*Status](t)(r.Status(ctx)); st.LastFetch == 0 {
		t.Error("LastFetch not set after a fetch")
	}
	if _, err := r.Checkout(ctx, "origin/theirs", "remote"); err != nil {
		t.Fatal(err)
	}
	if st := must[*Status](t)(r.Status(ctx)); st.Branch != "theirs" || st.Upstream != "origin/theirs" {
		t.Errorf("after tracking checkout: %+v", st)
	}

	r.gitIn(other, "commit", "-q", "--allow-empty", "-m", "more of their work")
	r.gitIn(other, "push", "-q", "origin", "theirs")
	if _, err := r.Pull(ctx, "ff-only"); err != nil {
		t.Fatal(err)
	}
	if got := r.git("log", "-1", "--format=%s"); got != "more of their work" {
		t.Errorf("after pull HEAD = %q", got)
	}

	// Both sides move on: the push is refused, first because the remote has
	// commits we have not fetched, then, after a fetch, because they would
	// be lost. Either way the error says so with a code.
	r.gitIn(other, "commit", "-q", "--allow-empty", "-m", "theirs again")
	r.gitIn(other, "push", "-q", "origin", "theirs")
	r.commit("ours")
	for _, step := range []string{"before fetch", "after fetch"} {
		if step == "after fetch" {
			if _, err := r.Fetch(ctx); err != nil {
				t.Fatal(err)
			}
		}
		var ge *Error
		if _, err := r.Push(ctx, false); !errors.As(err, &ge) || ge.Code != CodePushRejected {
			t.Errorf("rejected push %s: err = %v (%+v), want %s", step, err, ge, CodePushRejected)
		}
	}
}

func TestPushRejected(t *testing.T) {
	for stderr, want := range map[string]bool{
		"To /tmp/origin\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs":      true,
		"To /tmp/origin\n ! [rejected]        main -> main (non-fast-forward)\nerror: failed to push some refs": true,
		"To /tmp/origin\n ! [rejected]        main -> main (stale info)\n":                                      false,
		"To /tmp/origin\n ! [remote rejected] main -> main (pre-receive hook declined)\n":                       false,
		"fatal: could not read from remote repository":                                                          false,
	} {
		if got := pushRejected(stderr); got != want {
			t.Errorf("pushRejected(%q) = %v, want %v", stderr, got, want)
		}
	}
}

func TestStash(t *testing.T) {
	r := newTestRepo(t)
	r.write("a.txt", "x\n")
	r.commit("base")
	r.write("a.txt", "changed\n")
	r.write("new.txt", "untracked\n")

	if _, err := r.StashPush(ctx, "Half-done idea", true); err != nil {
		t.Fatal(err)
	}
	if got := r.git("status", "--porcelain"); got != "" {
		t.Errorf("after stash: %q", got)
	}
	stashes := must[*Refs](t)(r.Refs(ctx)).Stashes
	if len(stashes) != 1 || stashes[0].Message != "Half-done idea" || stashes[0].Ref != "stash@{0}" {
		t.Fatalf("stashes = %+v", stashes)
	}
	if _, err := r.StashAction(ctx, "pop", 0); err != nil {
		t.Fatal(err)
	}
	if got := r.git("status", "--porcelain"); got != "M a.txt\n?? new.txt" {
		t.Errorf("after pop: %q", got)
	}
	if _, err := r.StashAction(ctx, "explode", 0); !errors.Is(err, ErrInvalid) {
		t.Errorf("bad stash action: err = %v", err)
	}
}

func TestConflictAndResolve(t *testing.T) {
	r := newTestRepo(t)
	r.write("a.txt", "base\n")
	r.commit("base")
	r.git("switch", "-q", "-c", "side")
	r.write("a.txt", "side\n")
	side := r.commit("side change")
	r.git("switch", "-q", "main")
	r.write("a.txt", "main\n")
	r.commit("main change")

	var ge *Error
	if _, err := r.Merge(ctx, "side"); !errors.As(err, &ge) {
		t.Fatalf("conflicting merge: err = %v, want *Error", err)
	}
	st := must[*Status](t)(r.Status(ctx))
	if st.State != "merge" || len(st.Files) != 1 || !st.Files[0].Conflict {
		t.Fatalf("status during merge = %+v", st)
	}
	// A conflicted file is shown against HEAD, markers included.
	d := must[*FileDiff](t)(r.Diff(ctx, DiffRequest{Scope: "unstaged", Path: "a.txt"}))
	if len(d.Hunks) == 0 || !strings.Contains(d.Hunks[0].Lines[0].Text+d.Hunks[0].Lines[1].Text, "<<<<<<<") {
		t.Errorf("conflict diff = %+v", d.Hunks)
	}
	if _, err := r.Resolve(ctx, "abort"); err != nil {
		t.Fatal(err)
	}
	if st := must[*Status](t)(r.Status(ctx)); st.State != "" || len(st.Files) != 0 {
		t.Errorf("after abort = %+v", st)
	}

	// Cherry-pick the same change, resolve it by hand, and continue.
	if _, err := r.CherryPick(ctx, side); !errors.As(err, &ge) {
		t.Fatalf("conflicting cherry-pick: err = %v", err)
	}
	if st := must[*Status](t)(r.Status(ctx)); st.State != "cherry-pick" {
		t.Fatalf("state = %q", st.State)
	}
	r.write("a.txt", "resolved\n")
	if err := r.Stage(ctx, []string{"a.txt"}); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Resolve(ctx, "continue"); err != nil {
		t.Fatal(err)
	}
	if got := r.git("log", "-1", "--format=%s"); got != "side change" {
		t.Errorf("after continue HEAD = %q", got)
	}

	if _, err := r.Revert(ctx, "HEAD"); err != nil {
		t.Fatal(err)
	}
	if got := r.git("show", "HEAD:a.txt"); got != "main" {
		t.Errorf("after revert a.txt = %q", got)
	}
	if _, err := r.Resolve(ctx, "continue"); !errors.Is(err, ErrInvalid) {
		t.Errorf("continue with nothing in progress: err = %v", err)
	}
}

func TestCommitMessageAndAmend(t *testing.T) {
	r := newTestRepo(t)
	r.write("a.txt", "x\n")
	if err := r.StageAll(ctx); err != nil {
		t.Fatal(err)
	}
	// Lines starting with # must survive: nobody is editing in an editor.
	msg := "Fix #12: handle \"quotes\" and $vars\n\n# not a comment\n-m looks like a flag"
	if _, err := r.CreateCommit(ctx, msg, false); err != nil {
		t.Fatal(err)
	}
	if got := r.git("log", "-1", "--format=%B"); got != msg {
		t.Errorf("message = %q, want %q", got, msg)
	}
	if _, err := r.CreateCommit(ctx, "Reworded", true); err != nil {
		t.Fatal(err)
	}
	if got := r.git("log", "--format=%s"); got != "Reworded" {
		t.Errorf("after amend log = %q", got)
	}
	if _, err := r.CreateCommit(ctx, "  \n", false); !errors.Is(err, ErrInvalid) {
		t.Errorf("empty message: err = %v", err)
	}
}

func TestOpen(t *testing.T) {
	r := newTestRepo(t)
	r.write("sub/dir/f.txt", "x\n")
	// Opening a subdirectory finds the work tree root.
	sub := must[*Repo](t)(Open(ctx, filepath.Join(r.Path, "sub", "dir")))
	if sub.Path != r.Path {
		t.Errorf("Open(subdir).Path = %q, want %q", sub.Path, r.Path)
	}
	if _, err := Open(ctx, t.TempDir()); err == nil {
		t.Error("opened a directory that is not a repository")
	}
	if _, err := Open(ctx, filepath.Join(r.Path, "missing")); err == nil {
		t.Error("opened a directory that does not exist")
	}
}

func TestPathsAreLiteral(t *testing.T) {
	r := newTestRepo(t)
	r.write("keep.txt", "x\n")
	r.commit("base")
	// A file whose name is a glob must not drag its matches along.
	r.write("*.txt", "star\n")
	r.write("other.txt", "other\n")
	r.write("keep.txt", "changed\n")

	if err := r.Stage(ctx, []string{"*.txt"}); err != nil {
		t.Fatal(err)
	}
	if got := r.git("diff", "--cached", "--name-only"); got != "*.txt" {
		t.Errorf("staged %q, want only the file named *.txt", got)
	}
	if d := must[*FileDiff](t)(r.Diff(ctx, DiffRequest{Scope: "staged", Path: "*.txt"})); d.Additions != 1 {
		t.Errorf("diff of the literal file = %+v", d)
	}
	if err := r.Unstage(ctx, []string{"*.txt"}); err != nil {
		t.Fatal(err)
	}
	if err := r.Discard(ctx, []string{"*.txt"}); err != nil {
		t.Fatal(err)
	}
	if got := r.git("status", "--porcelain"); got != "M keep.txt\n?? other.txt" {
		t.Errorf("discarding the literal file touched others: %q", got)
	}
}
