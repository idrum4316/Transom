package git

import (
	"context"
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
)

// maxStatusFiles bounds the file list sent to the browser.
const maxStatusFiles = 5000

// FileStatus describes one changed path in the working copy. A path can be
// both staged and unstaged when the index and the work tree each differ.
type FileStatus struct {
	Path     string `json:"path"`
	OrigPath string `json:"origPath,omitempty"`
	// Staged is the change recorded in the index relative to HEAD.
	Staged string `json:"staged,omitempty" ts:"ChangeKind"`
	// Unstaged is the change in the work tree relative to the index.
	Unstaged string `json:"unstaged,omitempty" ts:"ChangeKind"`
	Conflict bool   `json:"conflict,omitempty"`
	// Submodule is set when the path is a submodule, and says what has
	// changed in its work tree.
	Submodule *SubmoduleStatus `json:"submodule,omitempty"`
	// Nested is set on an untracked directory that holds a repository of
	// its own without being a submodule.
	Nested bool `json:"nested,omitempty"`
}

// Status is the state of the working copy.
type Status struct {
	Branch   string `json:"branch"`
	Head     string `json:"head"`
	Detached bool   `json:"detached"`
	Upstream string `json:"upstream"`
	Ahead    int    `json:"ahead"`
	Behind   int    `json:"behind"`
	// State names an operation that is in progress: merge, rebase,
	// cherry-pick, revert or bisect.
	State     string       `json:"state" ts:"RepoState"`
	Files     []FileStatus `json:"files"`
	Truncated bool         `json:"truncated,omitempty"`
	// LastFetch is when FETCH_HEAD was last written, in unix seconds.
	LastFetch int64 `json:"lastFetch"`
	// RefsHash changes whenever any ref or HEAD moves; the browser uses it
	// to know when history needs reloading.
	RefsHash string `json:"refsHash"`
	// WorktreeHash changes whenever anything else here does, and whenever a
	// changed file or the index is written to; the browser uses it to know
	// when status and working-copy diffs need reloading.
	WorktreeHash string `json:"worktreeHash"`
}

// Status reports the branch, sync state and changed files.
func (r *Repo) Status(ctx context.Context) (*Status, error) {
	out, err := r.read(ctx, "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all")
	if err != nil {
		return nil, err
	}
	st := parseStatus(out)
	st.State = r.state()
	if fi, err := os.Stat(filepath.Join(r.commonDir, "FETCH_HEAD")); err == nil {
		st.LastFetch = fi.ModTime().Unix()
	}

	refs, err := r.read(ctx, "for-each-ref", "--format=%(objectname) %(refname)")
	if err != nil {
		return nil, err
	}
	h := sha1.New()
	h.Write([]byte(st.Head + "\x00" + st.Branch + "\x00"))
	h.Write(refs)
	st.RefsHash = hex.EncodeToString(h.Sum(nil))[:16]
	st.WorktreeHash = r.worktreeHash(out, st, r.submoduleHeads(ctx, st.Files)+r.submoduleCheckouts(ctx))
	return st, nil
}

// submoduleHeads names the commit checked out in each submodule that has
// another one than the index records. Git status reports only that it has,
// and says the same whichever other commit it is.
func (r *Repo) submoduleHeads(ctx context.Context, files []FileStatus) string {
	var b strings.Builder
	for _, f := range files {
		if f.Submodule == nil || !f.Submodule.Commit {
			continue
		}
		head, _ := submoduleHead(ctx, filepath.Join(r.Path, filepath.FromSlash(f.Path)))
		fmt.Fprintf(&b, "%s %s\x00", head, f.Path)
	}
	return b.String()
}

// submoduleCheckouts says of each submodule in .gitmodules whether its
// folder holds a checkout, by its .git entry: git submodule update puts one
// there and deinit takes it away. When the submodule is at its recorded
// commit, neither changes git status's output or the index, and an update
// after a separate git submodule init leaves the config as it was too.
func (r *Repo) submoduleCheckouts(ctx context.Context) string {
	modules, _ := r.gitmodules(ctx)
	var b strings.Builder
	for _, path := range slices.Sorted(maps.Keys(modules)) {
		// Only whether it is there and what it is: the time of a .git
		// directory moves whenever git writes inside it.
		kind := "-"
		if fi, err := os.Lstat(filepath.Join(r.Path, filepath.FromSlash(path), ".git")); err == nil {
			kind = fi.Mode().Type().String()
		}
		fmt.Fprintf(&b, "%s %s\x00", kind, path)
	}
	return b.String()
}

// worktreeHash digests what git status printed, the state outside it that
// Status reports, the state of submodules it leaves out (see
// submoduleHeads and submoduleCheckouts), and the size and modification
// time of the index and of every changed file. The file stats catch an
// edit to a file that was already modified, which leaves git's output as it
// was but changes its diff.
func (r *Repo) worktreeHash(statusOut []byte, st *Status, submodules string) string {
	h := sha1.New()
	h.Write(statusOut)
	h.Write([]byte(submodules))
	fmt.Fprintf(h, "\x00%s\x00%d\x00%t\x00", st.State, st.LastFetch, st.Truncated)
	stamp := func(path string) {
		if fi, err := os.Lstat(path); err == nil {
			fmt.Fprintf(h, "%d %d %o\x00", fi.Size(), fi.ModTime().UnixNano(), fi.Mode())
		} else {
			h.Write([]byte("-\x00"))
		}
	}
	stamp(filepath.Join(r.gitDir, "index"))
	for _, f := range st.Files {
		stamp(filepath.Join(r.Path, filepath.FromSlash(f.Path)))
	}
	return hex.EncodeToString(h.Sum(nil))[:16]
}

func (r *Repo) state() string {
	exists := func(name string) bool {
		_, err := os.Stat(filepath.Join(r.gitDir, name))
		return err == nil
	}
	switch {
	case exists("rebase-merge"), exists("rebase-apply"):
		return StateRebase
	case exists("MERGE_HEAD"):
		return StateMerge
	case exists("CHERRY_PICK_HEAD"):
		return StateCherryPick
	case exists("REVERT_HEAD"):
		return StateRevert
	case exists("BISECT_LOG"):
		return StateBisect
	}
	return StateNone
}

func changeKind(c byte) string {
	switch c {
	case 'M':
		return KindModified
	case 'T':
		return KindTypeChange
	case 'A':
		return KindAdded
	case 'D':
		return KindDeleted
	case 'R':
		return KindRenamed
	case 'C':
		return KindCopied
	}
	return ""
}

// parseStatus reads `git status --porcelain=v2 --branch -z` output.
func parseStatus(out []byte) *Status {
	st := &Status{Files: []FileStatus{}}
	toks := strings.Split(string(out), "\x00")
	for i := 0; i < len(toks); i++ {
		tok := toks[i]
		if len(tok) < 2 {
			continue
		}
		var f FileStatus
		switch tok[0] {
		case '#':
			fields := strings.Fields(tok)
			if len(fields) < 3 {
				continue
			}
			switch fields[1] {
			case "branch.oid":
				if fields[2] != "(initial)" {
					st.Head = fields[2]
				}
			case "branch.head":
				if fields[2] == "(detached)" {
					st.Detached = true
				} else {
					st.Branch = fields[2]
				}
			case "branch.upstream":
				st.Upstream = fields[2]
			case "branch.ab":
				if len(fields) >= 4 {
					st.Ahead, _ = strconv.Atoi(strings.TrimPrefix(fields[2], "+"))
					st.Behind, _ = strconv.Atoi(strings.TrimPrefix(fields[3], "-"))
				}
			}
			continue
		case '1':
			// 1 XY sub mH mI mW hH hI path
			p := strings.SplitN(tok, " ", 9)
			if len(p) < 9 {
				continue
			}
			f = FileStatus{Path: p[8], Staged: changeKind(p[1][0]), Unstaged: changeKind(p[1][1]), Submodule: parseSubmoduleField(p[2])}
		case '2':
			// 2 XY sub mH mI mW hH hI Xscore path NUL origPath
			p := strings.SplitN(tok, " ", 10)
			if len(p) < 10 {
				continue
			}
			f = FileStatus{Path: p[9], Staged: changeKind(p[1][0]), Unstaged: changeKind(p[1][1]), Submodule: parseSubmoduleField(p[2])}
			if i+1 < len(toks) {
				i++
				f.OrigPath = toks[i]
			}
		case 'u':
			// u XY sub m1 m2 m3 mW h1 h2 h3 path
			p := strings.SplitN(tok, " ", 11)
			if len(p) < 11 {
				continue
			}
			f = FileStatus{Path: p[10], Unstaged: KindModified, Conflict: true, Submodule: parseSubmoduleField(p[2])}
		case '?':
			f = FileStatus{Path: tok[2:], Unstaged: KindUntracked}
			// Listing untracked files one by one, git names a directory
			// only when it holds a repository of its own, which git does
			// not look inside.
			if dir, ok := strings.CutSuffix(f.Path, "/"); ok {
				f.Path, f.Nested = dir, true
			}
		default:
			continue
		}
		if len(st.Files) >= maxStatusFiles {
			st.Truncated = true
			continue
		}
		st.Files = append(st.Files, f)
	}
	return st
}
