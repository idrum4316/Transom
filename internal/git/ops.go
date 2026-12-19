package git

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"strings"
)

// Stage adds paths to the index, recording deletions too. A nested
// repository is refused; see StageAll.
func (r *Repo) Stage(ctx context.Context, paths []string) error {
	if err := checkPaths(paths); err != nil {
		return err
	}
	nested, err := r.nestedRepos(ctx, paths...)
	if err != nil {
		return err
	}
	if len(nested) > 0 {
		return errNested(nested[0], "staging it would record its commit with nowhere to fetch it from, "+
			"so clones would get an empty folder. Add it with git submodule add, or list it in .gitignore")
	}
	return r.writePaths(ctx, append([]string{"add", "-A", "--"}, paths...)...)
}

// StageAll stages every change in the work tree, but for nested
// repositories: git add would record each as a submodule with no URL to
// fetch it from, and only hint at it on stderr.
func (r *Repo) StageAll(ctx context.Context) error {
	nested, err := r.nestedRepos(ctx)
	if err != nil {
		return err
	}
	args := []string{"add", "-A"}
	if len(nested) > 0 {
		args = append(args, "--", ".")
		for _, dir := range nested {
			args = append(args, ":(exclude,literal)"+dir+"/")
		}
	}
	_, err = r.write(ctx, nil, args...)
	return err
}

// Unstage resets paths in the index to HEAD.
func (r *Repo) Unstage(ctx context.Context, paths []string) error {
	if err := checkPaths(paths); err != nil {
		return err
	}
	args := []string{"restore", "--staged", "--"}
	if !r.hasHead(ctx) {
		args = []string{"rm", "--cached", "-r", "-q", "--"}
	}
	return r.writePaths(ctx, append(args, paths...)...)
}

// UnstageAll empties the index back to HEAD.
func (r *Repo) UnstageAll(ctx context.Context) error {
	args := []string{"reset", "-q"}
	if !r.hasHead(ctx) {
		args = []string{"rm", "--cached", "-r", "-q", "--", "."}
	}
	_, err := r.write(ctx, nil, args...)
	return err
}

// Discard throws away work tree changes: tracked files go back to what the
// index holds, new files are deleted. A file added with `git add -N` counts
// as new: its index entry holds no content to go back to, and goes with it.
//
// A submodule goes back to the commit the index records for it, checked out
// detached; changes to its files are its own and stay. It is refused when
// that commit is the one it has, or when the one it has would be left
// behind; see checkoutRecorded. A nested repository is refused: it is a
// whole repository, not a new file. So is a file with conflicts: the index
// holds each side of it instead of one version to go back to. Any refusal
// comes before anything is discarded.
func (r *Repo) Discard(ctx context.Context, paths []string) error {
	if err := checkPaths(paths); err != nil {
		return err
	}
	untracked, err := r.pathSet(ctx, []string{"ls-files", "-z", "--others", "--exclude-standard", "--"}, paths)
	if err != nil {
		return err
	}
	// The work tree diff shows a file added with git add -N as new.
	intentToAdd, err := r.pathSet(ctx, []string{"diff-files", "-z", "--name-only", "--diff-filter=A", "--"}, paths)
	if err != nil {
		return err
	}
	conflicts, err := r.pathSet(ctx, []string{"diff-files", "-z", "--name-only", "--diff-filter=U", "--"}, paths)
	if err != nil {
		return err
	}
	links, err := r.gitlinks(ctx, paths)
	if err != nil {
		return err
	}
	var tracked, remove, unadd []string
	submodules := map[string]string{}
	for _, p := range paths {
		switch {
		case conflicts[p]:
			return invalidf("%s has conflicts; resolve them before discarding it", p)
		case untracked[strings.TrimSuffix(p, "/")+"/"]:
			return errNested(strings.TrimSuffix(p, "/"), "Transom does not delete it. Delete the folder yourself if you no longer want it")
		case untracked[p]:
			remove = append(remove, p)
		case intentToAdd[p]:
			unadd = append(unadd, p)
		case links[p] != "" && r.submoduleDir(ctx, p) != "":
			submodules[p] = links[p]
		default:
			// Including a submodule whose folder was removed, which
			// git restore puts back, empty, as a clone leaves it.
			tracked = append(tracked, p)
		}
	}
	if len(submodules) > 0 {
		if err := r.checkoutRecorded(ctx, submodules); err != nil {
			return err
		}
	}
	if err := r.writeChunks(ctx, []string{"restore", "--worktree", "--"}, tracked); err != nil {
		return err
	}
	if err := r.writeChunks(ctx, []string{"clean", "-f", "-q", "--"}, remove); err != nil {
		return err
	}
	return r.writeChunks(ctx, []string{"rm", "-f", "-q", "--"}, unadd)
}

// maxPathBytes bounds the paths handed to one git command. Windows caps a
// whole command line at 32767 characters, which a few hundred paths reach.
const maxPathBytes = 16 << 10

// pathChunks splits paths into runs that each fit on one command line.
func pathChunks(paths []string) [][]string {
	var chunks [][]string
	start, size := 0, 0
	for i, p := range paths {
		// A space between arguments, and quotes should the path need them.
		n := len(p) + 3
		if i > start && size+n > maxPathBytes {
			chunks = append(chunks, paths[start:i])
			start, size = i, 0
		}
		size += n
	}
	if start < len(paths) {
		chunks = append(chunks, paths[start:])
	}
	return chunks
}

// writeChunks runs a git command that ends in pathspecs once for each run
// of paths that fits on a command line, and not at all for no paths.
func (r *Repo) writeChunks(ctx context.Context, args, paths []string) error {
	for _, chunk := range pathChunks(paths) {
		if err := r.writePaths(ctx, append(slices.Clip(args), chunk...)...); err != nil {
			return err
		}
	}
	return nil
}

// pathSet runs a git command that lists paths split by NULs once for each
// run of paths that fits on a command line, and returns them as a set.
func (r *Repo) pathSet(ctx context.Context, args, paths []string) (map[string]bool, error) {
	set := map[string]bool{}
	for _, chunk := range pathChunks(paths) {
		out, err := r.readOpts(ctx, cmdOpts{literal: true}, append(slices.Clip(args), chunk...)...)
		if err != nil {
			return nil, err
		}
		for _, p := range strings.Split(string(out), "\x00") {
			if p != "" {
				set[p] = true
			}
		}
	}
	return set, nil
}

// CreateCommit commits the index with the given message.
func (r *Repo) CreateCommit(ctx context.Context, message string, amend bool) (string, error) {
	if strings.TrimSpace(message) == "" {
		return "", invalidf("commit message is empty")
	}
	args := []string{"commit", "-F", "-"}
	if amend {
		args = append(args, "--amend")
	}
	return r.write(ctx, strings.NewReader(message), args...)
}

// Checkout switches to a branch, creates a tracking branch for a remote
// branch, or detaches HEAD at a commit or tag.
func (r *Repo) Checkout(ctx context.Context, ref, kind string) (string, error) {
	if err := checkRev(ref); err != nil {
		return "", err
	}
	switch kind {
	case "branch":
		return r.write(ctx, nil, "switch", ref)
	case "remote":
		// origin/topic → local "topic" tracking it; reuse the local branch
		// if one of that name already exists.
		_, local, ok := strings.Cut(ref, "/")
		if !ok {
			return "", invalidf("bad remote branch %q", ref)
		}
		if _, err := r.read(ctx, "show-ref", "--verify", "--quiet", "refs/heads/"+local); err == nil {
			return r.write(ctx, nil, "switch", local)
		}
		return r.write(ctx, nil, "switch", "--track", ref)
	case "commit", "tag":
		return r.write(ctx, nil, "switch", "--detach", ref)
	}
	return "", invalidf("bad checkout kind %q", kind)
}

func (r *Repo) checkBranchName(ctx context.Context, name string) error {
	if err := checkRev(name); err != nil {
		return err
	}
	if _, err := r.read(ctx, "check-ref-format", "--branch", name); err != nil {
		return invalidf("%q is not a valid branch name", name)
	}
	return nil
}

// CreateBranch creates a branch at startPoint (HEAD when empty), optionally
// switching to it.
func (r *Repo) CreateBranch(ctx context.Context, name, startPoint string, checkout bool) (string, error) {
	if err := r.checkBranchName(ctx, name); err != nil {
		return "", err
	}
	args := []string{"branch", name}
	if checkout {
		args = []string{"switch", "-c", name}
	}
	if startPoint != "" {
		if err := checkRev(startPoint); err != nil {
			return "", err
		}
		args = append(args, startPoint)
	}
	return r.write(ctx, nil, args...)
}

// DeleteBranch deletes a local branch; force also deletes unmerged ones.
func (r *Repo) DeleteBranch(ctx context.Context, name string, force bool) (string, error) {
	if err := checkRev(name); err != nil {
		return "", err
	}
	flag := "-d"
	if force {
		flag = "-D"
	}
	out, err := r.write(ctx, nil, "branch", flag, "--", name)
	var ge *Error
	if !force && errors.As(err, &ge) && !r.checkedOut(ctx, name) && r.unmerged(ctx, name) {
		ge.Code = CodeBranchNotMerged
	}
	return out, err
}

// checkedOut reports whether branch is the HEAD of any worktree, which
// `git branch` refuses to delete even with force. It errs towards true, so
// that a failure to ask never earns a refusal the branch-not-merged code.
func (r *Repo) checkedOut(ctx context.Context, branch string) bool {
	out, err := r.read(ctx, "for-each-ref", "--format=%(worktreepath)", "refs/heads/"+branch)
	return err != nil || strings.TrimSpace(string(out)) != ""
}

// unmerged reports whether branch has commits that `git branch -d` would
// refuse to lose: ones missing from its upstream, or from HEAD when it has
// none. git's own message says so in the user's language, so this asks
// again rather than reading it.
func (r *Repo) unmerged(ctx context.Context, branch string) bool {
	ref := "refs/heads/" + branch
	into := "HEAD"
	if out, err := r.read(ctx, "rev-parse", "--verify", "--quiet", "--symbolic-full-name", branch+"@{upstream}"); err == nil {
		into = strings.TrimSpace(string(out))
	}
	_, err := r.read(ctx, "merge-base", "--is-ancestor", ref, into)
	var ge *Error
	return errors.As(err, &ge) && ge.ExitCode == 1
}

// CreateTag creates a lightweight tag at rev.
func (r *Repo) CreateTag(ctx context.Context, name, rev string) (string, error) {
	if err := checkRev(name); err != nil {
		return "", err
	}
	if _, err := r.read(ctx, "check-ref-format", "refs/tags/"+name); err != nil {
		return "", invalidf("%q is not a valid tag name", name)
	}
	args := []string{"tag", "--", name}
	if rev != "" {
		if err := checkRev(rev); err != nil {
			return "", err
		}
		args = append(args, rev)
	}
	return r.write(ctx, nil, args...)
}

// DeleteTag deletes a local tag.
func (r *Repo) DeleteTag(ctx context.Context, name string) (string, error) {
	if err := checkRev(name); err != nil {
		return "", err
	}
	return r.write(ctx, nil, "tag", "-d", "--", name)
}

// Fetch updates every remote and prunes branches deleted upstream. It
// reports progress to the context's Progress; see WithProgress.
func (r *Repo) Fetch(ctx context.Context) (string, error) {
	return r.network(ctx, "fetch", "--all", "--prune")
}

// Pull integrates the upstream branch. Mode is "" (follow git config),
// "rebase" or "ff-only". It reports progress like Fetch.
func (r *Repo) Pull(ctx context.Context, mode string) (string, error) {
	args := []string{"pull"}
	switch mode {
	case "":
	case "rebase":
		args = append(args, "--rebase")
	case "ff-only":
		args = append(args, "--ff-only")
	default:
		return "", invalidf("bad pull mode %q", mode)
	}
	return r.network(ctx, args...)
}

// Push publishes the current branch. A branch without an upstream is pushed
// to origin (or the only remote) and set to track it. It reports progress
// like Fetch.
func (r *Repo) Push(ctx context.Context, force bool) (string, error) {
	args := []string{"push"}
	if force {
		args = append(args, "--force-with-lease")
	}
	st, err := r.Status(ctx)
	if err != nil {
		return "", err
	}
	if st.Detached || st.Branch == "" {
		return "", invalidf("HEAD is detached; check out a branch before pushing")
	}
	if st.Upstream == "" {
		remote, err := r.defaultRemote(ctx)
		if err != nil {
			return "", err
		}
		args = append(args, "--set-upstream", remote, st.Branch)
	}
	out, err := r.network(ctx, args...)
	var ge *Error
	if errors.As(err, &ge) && pushRejected(ge.Stderr) {
		ge.Code = CodePushRejected
	}
	return out, err
}

// pushRejected reports whether git push's report on stderr has a ref
// refused because the remote has commits the local branch lacks. The status
// words git prints there are not translated, unlike its hints.
func pushRejected(stderr string) bool {
	for _, line := range strings.Split(stderr, "\n") {
		line = strings.TrimSpace(line)
		if strings.HasPrefix(line, "! [rejected]") &&
			(strings.HasSuffix(line, "(non-fast-forward)") || strings.HasSuffix(line, "(fetch first)")) {
			return true
		}
	}
	return false
}

func (r *Repo) defaultRemote(ctx context.Context) (string, error) {
	out, err := r.read(ctx, "remote")
	if err != nil {
		return "", err
	}
	remotes := strings.Fields(string(out))
	if len(remotes) == 0 {
		return "", invalidf("this repository has no remote to push to")
	}
	for _, name := range remotes {
		if name == "origin" {
			return name, nil
		}
	}
	return remotes[0], nil
}

// StashPush saves the working copy to a new stash.
func (r *Repo) StashPush(ctx context.Context, message string, includeUntracked bool) (string, error) {
	args := []string{"stash", "push"}
	if includeUntracked {
		args = append(args, "--include-untracked")
	}
	if msg := strings.TrimSpace(message); msg != "" {
		args = append(args, "-m", msg)
	}
	return r.write(ctx, nil, args...)
}

// StashAction runs apply, pop or drop on stash number index.
func (r *Repo) StashAction(ctx context.Context, action string, index int) (string, error) {
	switch action {
	case "apply", "pop", "drop":
	default:
		return "", invalidf("bad stash action %q", action)
	}
	if index < 0 {
		return "", invalidf("bad stash index")
	}
	return r.write(ctx, nil, "stash", action, "stash@{"+strconv.Itoa(index)+"}")
}

// mainline returns the -m argument needed to replay a merge commit.
func (r *Repo) mainline(ctx context.Context, rev string) ([]string, error) {
	parents, err := r.parents(ctx, rev)
	if err != nil {
		return nil, err
	}
	if len(parents) > 1 {
		return []string{"-m", "1"}, nil
	}
	return nil, nil
}

// CherryPick applies a commit onto the current branch.
func (r *Repo) CherryPick(ctx context.Context, rev string) (string, error) {
	if err := checkRev(rev); err != nil {
		return "", err
	}
	extra, err := r.mainline(ctx, rev)
	if err != nil {
		return "", err
	}
	return r.write(ctx, nil, append(append([]string{"cherry-pick"}, extra...), rev)...)
}

// Revert creates a commit undoing rev.
func (r *Repo) Revert(ctx context.Context, rev string) (string, error) {
	if err := checkRev(rev); err != nil {
		return "", err
	}
	extra, err := r.mainline(ctx, rev)
	if err != nil {
		return "", err
	}
	return r.write(ctx, nil, append(append([]string{"revert", "--no-edit"}, extra...), rev)...)
}

// Reset moves the current branch to rev. Mode is soft, mixed or hard.
func (r *Repo) Reset(ctx context.Context, rev, mode string) (string, error) {
	if err := checkRev(rev); err != nil {
		return "", err
	}
	switch mode {
	case "soft", "mixed", "hard":
	default:
		return "", invalidf("bad reset mode %q", mode)
	}
	return r.write(ctx, nil, "reset", "--"+mode, rev)
}

// Merge merges ref into the current branch.
func (r *Repo) Merge(ctx context.Context, ref string) (string, error) {
	if err := checkRev(ref); err != nil {
		return "", err
	}
	return r.write(ctx, nil, "merge", "--no-edit", ref)
}

// Rebase replays the current branch onto ref.
func (r *Repo) Rebase(ctx context.Context, ref string) (string, error) {
	if err := checkRev(ref); err != nil {
		return "", err
	}
	return r.write(ctx, nil, "rebase", ref)
}

// Resolve continues or aborts the operation in progress.
func (r *Repo) Resolve(ctx context.Context, action string) (string, error) {
	if action != "continue" && action != "abort" {
		return "", invalidf("bad action %q", action)
	}
	switch state := r.state(); state {
	case StateMerge:
		if action == "continue" {
			return r.write(ctx, nil, "commit", "--no-edit")
		}
		return r.write(ctx, nil, "merge", "--abort")
	case StateRebase, StateCherryPick, StateRevert:
		return r.write(ctx, nil, state, "--"+action)
	case StateBisect:
		if action == "abort" {
			return r.write(ctx, nil, "bisect", "reset")
		}
		return "", invalidf("a bisect cannot be continued from here")
	}
	return "", invalidf("no operation is in progress")
}
