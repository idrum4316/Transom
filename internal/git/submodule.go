package git

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

// Submodules, and repositories nested in the work tree without being
// submodules. Status, Diff and the commands that change the working copy
// each treat them a little differently from files; what they share is here.

// gitlinkMode is the mode under which git records a submodule's commit.
const gitlinkMode = "160000"

// maxSubmoduleCommits bounds the commits a SubmoduleDiff lists.
const maxSubmoduleCommits = 50

// SubmoduleStatus says how a submodule's work tree differs from what the
// index records for it.
type SubmoduleStatus struct {
	// Commit is set when another commit is checked out in it than the one
	// recorded.
	Commit bool `json:"commit,omitempty"`
	// Modified is set when its tracked files have changes.
	Modified bool `json:"modified,omitempty"`
	// Untracked is set when it has untracked files.
	Untracked bool `json:"untracked,omitempty"`
}

// SubmoduleDiff is how a submodule changed: the commit recorded for it on
// each side, and the commits between the two.
type SubmoduleDiff struct {
	// Old and New are the commits on each side. Old is empty when the
	// submodule was added, and New when it was removed.
	Old string `json:"old,omitempty"`
	New string `json:"new,omitempty"`
	// Added counts the commits New has and Old lacks, and Removed those Old
	// has and New lacks: a submodule moved back has only removed ones.
	Added   int `json:"added"`
	Removed int `json:"removed"`
	// Commits lists the first 50 of them, newest first.
	Commits []SubmoduleCommit `json:"commits"`
	// Missing is set when the commits between Old and New cannot be listed,
	// because the submodule is not checked out here or lacks one of them.
	Missing bool `json:"missing,omitempty"`
	// Modified and Untracked are set, in a diff of the work tree, when the
	// submodule's own files have changes, or it has untracked files. Those
	// belong to the submodule: they are committed there, not here.
	Modified  bool `json:"modified,omitempty"`
	Untracked bool `json:"untracked,omitempty"`
}

// SubmoduleCommit is one of the commits between the two sides of a
// SubmoduleDiff.
type SubmoduleCommit struct {
	Hash    string `json:"hash"`
	Author  string `json:"author"`
	Date    int64  `json:"date"`
	Subject string `json:"subject"`
	// Removed marks a commit Old has and New lacks.
	Removed bool `json:"removed,omitempty"`
}

// parseSubmoduleField reads the <sub> field of a git status --porcelain=v2
// entry: "N..." for a path that is not a submodule, else "S" and one flag
// each for a new commit (C), modified content (M) and untracked content (U),
// or a dot for each one that does not apply.
func parseSubmoduleField(field string) *SubmoduleStatus {
	if len(field) != 4 || field[0] != 'S' {
		return nil
	}
	return &SubmoduleStatus{Commit: field[1] == 'C', Modified: field[2] == 'M', Untracked: field[3] == 'U'}
}

// objectID returns id, or "" when it is git's all-zero id for a side that
// has nothing.
func objectID(id string) string {
	if strings.Trim(id, "0") == "" {
		return ""
	}
	return id
}

// submoduleDir returns the work tree of the submodule at path, or "" when
// it is not checked out. Git run in an empty or missing submodule directory
// would find this repository instead, so that is checked for: the directory
// must be the top of a work tree of its own.
func (r *Repo) submoduleDir(ctx context.Context, path string) string {
	dir := filepath.Join(r.Path, filepath.FromSlash(path))
	out, _, err := run(ctx, dir, cmdOpts{}, "rev-parse", "--show-prefix")
	if err != nil || strings.TrimSpace(string(out)) != "" {
		return ""
	}
	return dir
}

// submoduleHead returns the commit checked out in a submodule's work tree.
func submoduleHead(ctx context.Context, dir string) (string, error) {
	out, _, err := run(ctx, dir, cmdOpts{}, "rev-parse", "--verify", "--quiet", "HEAD^{commit}")
	return strings.TrimSpace(string(out)), err
}

// listSubmoduleCommits fills in the commits between s.Old and s.New, read
// from the submodule checked out at path.
func (r *Repo) listSubmoduleCommits(ctx context.Context, path string, s *SubmoduleDiff) error {
	if s.Old == "" || s.New == "" || s.Old == s.New {
		return nil
	}
	dir := r.submoduleDir(ctx, path)
	if dir == "" {
		s.Missing = true
		return nil
	}
	between := s.Old + "..." + s.New
	out, _, err := run(ctx, dir, cmdOpts{}, "rev-list", "--count", "--left-right", between)
	var ge *Error
	if errors.As(err, &ge) {
		// The submodule has not fetched one of the two commits.
		s.Missing = true
		return nil
	}
	if err != nil {
		return err
	}
	if _, err := fmt.Sscan(string(out), &s.Removed, &s.Added); err != nil {
		return fmt.Errorf("unexpected rev-list output %q", out)
	}

	out, _, err = run(ctx, dir, cmdOpts{}, "log", "-z", "--left-right", "--format=%m%H%x1f%an%x1f%at%x1f%s",
		"-n", strconv.Itoa(maxSubmoduleCommits), between)
	if err != nil {
		return err
	}
	for _, rec := range strings.Split(string(out), "\x00") {
		f := strings.SplitN(rec, "\x1f", 4)
		if len(f) < 4 || len(f[0]) < 2 {
			continue
		}
		c := SubmoduleCommit{Hash: f[0][1:], Author: f[1], Subject: f[3], Removed: f[0][0] == '<'}
		c.Date, _ = strconv.ParseInt(f[2], 10, 64)
		s.Commits = append(s.Commits, c)
	}
	return nil
}

// gitlink is an index entry that records a submodule's commit.
type gitlink struct {
	path, commit string
	// stage is "0", or the side of a conflict: "1", "2" or "3".
	stage string
}

// indexGitlinks lists the index's gitlinks among paths, or in the whole
// index when there are none, in index order. A conflicted submodule has one
// for each side that records a commit for it.
func (r *Repo) indexGitlinks(ctx context.Context, paths []string) ([]gitlink, error) {
	out, err := r.readOpts(ctx, cmdOpts{literal: true}, append([]string{"ls-files", "--stage", "-z", "--"}, paths...)...)
	if err != nil {
		return nil, err
	}
	var links []gitlink
	for _, entry := range strings.Split(string(out), "\x00") {
		// <mode> <object> <stage>\t<path>
		meta, path, ok := strings.Cut(entry, "\t")
		if f := strings.Fields(meta); ok && len(f) == 3 && f[0] == gitlinkMode {
			links = append(links, gitlink{path: path, commit: f[1], stage: f[2]})
		}
	}
	return links, nil
}

// gitlinks returns the commit the index records for each of paths that is
// a submodule and is not conflicted. No paths means none, not all.
func (r *Repo) gitlinks(ctx context.Context, paths []string) (map[string]string, error) {
	links := map[string]string{}
	for _, chunk := range pathChunks(paths) {
		entries, err := r.indexGitlinks(ctx, chunk)
		if err != nil {
			return nil, err
		}
		for _, l := range entries {
			if l.stage == "0" {
				links[l.path] = l.commit
			}
		}
	}
	return links, nil
}

// Submodule is a path for which the index records a commit, and the state
// of what is checked out there.
type Submodule struct {
	Path string `json:"path"`
	// Name and URL are its entry in .gitmodules, found by its path. Both
	// are empty when it has none.
	Name string `json:"name,omitempty"`
	URL  string `json:"url,omitempty"`
	// Registered is set when .gitmodules has an entry for it. Without one
	// it is a repository someone ran git add on: its commit is recorded,
	// but nobody else can fetch it.
	Registered bool `json:"registered"`
	// Recorded is the commit the index records for it; empty while it is
	// conflicted.
	Recorded string `json:"recorded"`
	// Head is the commit checked out in it; empty when it is not checked
	// out, as in a fresh clone.
	Head string `json:"head,omitempty"`
	// Conflict is set when a merge left it unmerged.
	Conflict bool `json:"conflict,omitempty"`
	// Modified is set when its tracked files have changes, and Untracked
	// when it has untracked files.
	Modified  bool `json:"modified,omitempty"`
	Untracked bool `json:"untracked,omitempty"`
}

// Submodules lists every path for which the index records a commit, in
// index order, with its entry in .gitmodules and what is checked out in it.
func (r *Repo) Submodules(ctx context.Context) ([]Submodule, error) {
	links, err := r.indexGitlinks(ctx, nil)
	if err != nil {
		return nil, err
	}
	subs := []Submodule{}
	at := map[string]int{}
	for _, l := range links {
		if i, ok := at[l.path]; ok {
			// Another side of a conflict.
			subs[i].Conflict = true
			continue
		}
		at[l.path] = len(subs)
		s := Submodule{Path: l.path, Conflict: l.stage != "0"}
		if !s.Conflict {
			s.Recorded = l.commit
		}
		subs = append(subs, s)
	}
	if len(subs) == 0 {
		return subs, nil
	}

	modules, err := r.gitmodules(ctx)
	if err != nil {
		return nil, err
	}
	var checkedOut []string
	for i := range subs {
		s := &subs[i]
		if m, ok := modules[s.Path]; ok {
			s.Name, s.URL, s.Registered = m.name, m.url, true
		}
		dir := r.submoduleDir(ctx, s.Path)
		if dir == "" {
			continue
		}
		head, err := submoduleHead(ctx, dir)
		var ge *Error
		if errors.As(err, &ge) {
			// A repository with no commit checked out, such as a clone
			// that failed half way: nothing to compare.
			continue
		}
		if err != nil {
			return nil, err
		}
		s.Head = head
		checkedOut = append(checkedOut, s.Path)
	}
	// submoduleDir takes any failure for a folder that is not checked out.
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if len(checkedOut) == 0 {
		return subs, nil
	}

	args := append([]string{"status", "--porcelain=v2", "-z", "--untracked-files=all", "--"}, checkedOut...)
	out, err := r.readOpts(ctx, cmdOpts{literal: true}, args...)
	if err != nil {
		return nil, err
	}
	for _, f := range parseStatus(out).Files {
		if i, ok := at[f.Path]; ok && f.Submodule != nil {
			subs[i].Modified, subs[i].Untracked = f.Submodule.Modified, f.Submodule.Untracked
		}
	}
	return subs, nil
}

// module is a submodule's entry in .gitmodules.
type module struct{ name, url string }

// gitmodules reads the work tree's .gitmodules, by each entry's path. Where
// two entries give the same path, the first is taken. There is none when
// the file is missing, or is not a regular file: git does not follow a
// .gitmodules that is a symbolic link either.
func (r *Repo) gitmodules(ctx context.Context) (map[string]module, error) {
	fi, err := os.Lstat(filepath.Join(r.Path, ".gitmodules"))
	if errors.Is(err, fs.ErrNotExist) || err == nil && !fi.Mode().IsRegular() {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	out, err := r.read(ctx, "config", "--file", ".gitmodules", "-z", "--list")
	if err != nil {
		return nil, err
	}
	// Each entry is submodule.<name>.<key>, a newline and the value. The
	// name may itself hold dots; the key never does.
	var names []string
	paths, urls := map[string]string{}, map[string]string{}
	for _, rec := range strings.Split(string(out), "\x00") {
		key, value, _ := strings.Cut(rec, "\n")
		rest, ok := strings.CutPrefix(key, "submodule.")
		dot := strings.LastIndexByte(rest, '.')
		if !ok || dot < 0 {
			continue
		}
		switch name := rest[:dot]; rest[dot+1:] {
		case "path":
			if _, seen := paths[name]; !seen {
				names = append(names, name)
			}
			paths[name] = value
		case "url":
			urls[name] = value
		}
	}
	modules := map[string]module{}
	for _, name := range names {
		if _, dup := modules[paths[name]]; !dup {
			modules[paths[name]] = module{name: name, url: urls[name]}
		}
	}
	return modules, nil
}

// nestedRepos lists the untracked directories among paths, or in the whole
// work tree when there are none, that hold a repository of their own. Git
// lists such a directory as one untracked entry with a trailing slash, as
// it does not look inside; that slash is left off here.
func (r *Repo) nestedRepos(ctx context.Context, paths ...string) ([]string, error) {
	args := []string{"ls-files", "-z", "--others", "--exclude-standard"}
	if len(paths) > 0 {
		args = append(append(args, "--"), paths...)
	}
	out, err := r.readOpts(ctx, cmdOpts{literal: true}, args...)
	if err != nil {
		return nil, err
	}
	var nested []string
	for _, p := range strings.Split(string(out), "\x00") {
		if dir, ok := strings.CutSuffix(p, "/"); ok {
			nested = append(nested, dir)
		}
	}
	return nested, nil
}

// errNested refuses an operation on a nested repository.
func errNested(path, what string) error {
	return invalidf("%s is a repository of its own, not a submodule: %s", path, what)
}

// checkoutRecorded checks out in each submodule the commit the index records
// for it, the way `git submodule update --checkout` does, and leaves changes
// in its files as they are, or refuses if they are in the way. It checks
// every submodule before changing any. A submodule whose own checked-out
// commit is held by no branch or tag is refused, as checking out another
// would leave that commit behind.
func (r *Repo) checkoutRecorded(ctx context.Context, recorded map[string]string) error {
	type checkout struct{ path, dir, commit string }
	var todo []checkout
	for _, path := range slices.Sorted(maps.Keys(recorded)) {
		commit := recorded[path]
		dir := r.submoduleDir(ctx, path)
		if dir == "" {
			return invalidf("%s is not checked out", path)
		}
		head, err := submoduleHead(ctx, dir)
		if err != nil {
			return err
		}
		short := commit[:min(7, len(commit))]
		if head == commit {
			return invalidf("%s already has its recorded commit checked out; its changes are inside it, so open it as a repository to discard them", path)
		}
		if _, _, err := run(ctx, dir, cmdOpts{}, "cat-file", "-e", commit+"^{commit}"); err != nil {
			return invalidf("%s does not have the commit recorded for it, %s; fetch in %s, then try again", path, short, path)
		}
		if _, _, err := run(ctx, dir, cmdOpts{}, "symbolic-ref", "--quiet", "HEAD"); err != nil {
			out, _, err := run(ctx, dir, cmdOpts{}, "for-each-ref", "--count=1", "--contains", head, "--format=%(refname)")
			if err != nil {
				return err
			}
			if strings.TrimSpace(string(out)) == "" {
				return invalidf("%s has commit %s checked out, which no branch or tag holds, so checking out %s would leave it behind; create a branch for it in %s first",
					path, head[:min(7, len(head))], short, path)
			}
		}
		todo = append(todo, checkout{path, dir, commit})
	}
	for _, c := range todo {
		if _, err := r.writeIn(ctx, c.dir, cmdOpts{}, "switch", "--quiet", "--detach", c.commit); err != nil {
			// Git names files by their paths in the submodule, which
			// could be taken for paths in this repository.
			var ge *Error
			if errors.As(err, &ge) {
				ge.Stderr = "In the submodule " + c.path + ":\n" + strings.TrimSpace(ge.Stderr)
			}
			return err
		}
	}
	return nil
}
