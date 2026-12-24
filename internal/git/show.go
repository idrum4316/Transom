package git

import (
	"context"
	"strconv"
	"strings"
)

// FileChange is one file touched by a commit or a comparison.
type FileChange struct {
	Path      string `json:"path"`
	OldPath   string `json:"oldPath,omitempty"`
	Status    string `json:"status" ts:"ChangeKind"`
	Additions int    `json:"additions"`
	Deletions int    `json:"deletions"`
	Binary    bool   `json:"binary,omitempty"`
	// Submodule is set when the path is a submodule, which has no lines to
	// count: git counts its commit as one line removed and one added.
	Submodule bool `json:"submodule,omitempty"`
}

// CommitDetail is everything the commit panel shows.
type CommitDetail struct {
	Commit
	Body           string       `json:"body"`
	Committer      string       `json:"committer"`
	CommitterEmail string       `json:"committerEmail"`
	CommitDate     int64        `json:"commitDate"`
	Files          []FileChange `json:"files"`
	Additions      int          `json:"additions"`
	Deletions      int          `json:"deletions"`
}

const maxContainingBranches = 12

// Commit loads one commit with its changed files. Merges are compared
// against their first parent, root commits against the empty tree.
func (r *Repo) Commit(ctx context.Context, rev string) (*CommitDetail, error) {
	if err := checkRev(rev); err != nil {
		return nil, err
	}
	const format = "%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%ct%x1f%D%x1f%s%x1f%cn%x1f%ce%x1f%b"
	out, err := r.read(ctx, "show", "--no-patch", "--decorate=full", "--format="+format, rev+"^{commit}")
	if err != nil {
		return nil, err
	}
	f := strings.SplitN(strings.TrimRight(string(out), "\n"), "\x1f", 11)
	if len(f) < 11 {
		return nil, invalidf("unknown commit %q", rev)
	}
	d := &CommitDetail{Files: []FileChange{}}
	d.Hash, d.Parents, d.Author, d.Email, d.Subject = f[0], strings.Fields(f[1]), f[2], f[3], f[7]
	d.Date, _ = strconv.ParseInt(f[4], 10, 64)
	d.CommitDate, _ = strconv.ParseInt(f[5], 10, 64)
	d.Refs, d.Head = parseDecorations(f[6])
	d.Committer, d.CommitterEmail, d.Body = f[8], f[9], strings.TrimSpace(f[10])

	base := r.emptyTreeHash(ctx)
	if len(d.Parents) > 0 {
		base = d.Parents[0]
	}
	d.Files, d.Additions, d.Deletions, err = r.changedFiles(ctx, base, d.Hash)
	if err != nil {
		return nil, err
	}
	return d, nil
}

// changedFiles lists the files that differ between two commits or trees,
// with their line counts added up.
func (r *Repo) changedFiles(ctx context.Context, base, to string) (files []FileChange, additions, deletions int, err error) {
	raw, err := r.read(ctx, "diff", "--raw", "--numstat", "-z", "-M", "--no-ext-diff", base, to)
	if err != nil {
		return nil, 0, 0, err
	}
	files = parseRawNumstat(raw)
	for _, fc := range files {
		additions += fc.Additions
		deletions += fc.Deletions
	}
	return files, additions, deletions, nil
}

// Containing lists up to a dozen local branches that contain rev, falling
// back to remote branches when no local one does. It is separate from Commit
// because walking history from every branch tip can take seconds in a large
// repository, and the rest of the commit should not wait for it.
func (r *Repo) Containing(ctx context.Context, rev string) ([]string, error) {
	if err := checkRev(rev); err != nil {
		return nil, err
	}
	for _, namespace := range []string{"refs/heads", "refs/remotes"} {
		out, err := r.read(ctx, "for-each-ref", "--contains="+rev, "--count="+strconv.Itoa(maxContainingBranches),
			"--format=%(refname:short)%00%(symref)", namespace)
		if err != nil {
			return nil, err
		}
		names := []string{}
		for _, line := range strings.Split(string(out), "\n") {
			name, symref, _ := strings.Cut(line, "\x00")
			if name != "" && symref == "" {
				names = append(names, name)
			}
		}
		if len(names) > 0 {
			return names, nil
		}
	}
	return []string{}, nil
}

// parseRawNumstat reads `git diff --raw --numstat -z`: the raw section gives
// each path its status, the numstat section its line counts.
func parseRawNumstat(out []byte) []FileChange {
	toks := strings.Split(string(out), "\x00")
	files := []FileChange{}
	index := map[string]int{}
	for i := 0; i < len(toks); i++ {
		tok := toks[i]
		if tok == "" {
			continue
		}
		if tok[0] == ':' {
			// :oldmode newmode oldsha newsha status NUL path [NUL newpath]
			fields := strings.Fields(tok)
			if len(fields) < 5 || i+1 >= len(toks) {
				continue
			}
			status := fields[4]
			i++
			oldMode, newMode := strings.TrimPrefix(fields[0], ":"), fields[1]
			fc := FileChange{
				Path:   toks[i],
				Status: changeKind(status[0]),
				// On whichever side the path is: a removed one has no new mode.
				Submodule: newMode == gitlinkMode || (objectID(newMode) == "" && oldMode == gitlinkMode),
			}
			if (status[0] == 'R' || status[0] == 'C') && i+1 < len(toks) {
				i++
				fc.OldPath, fc.Path = fc.Path, toks[i]
			}
			if fc.Status == "" {
				fc.Status = KindModified
			}
			index[fc.Path] = len(files)
			files = append(files, fc)
			continue
		}
		// added TAB deleted TAB path, or for renames: added TAB deleted TAB NUL old NUL new
		parts := strings.SplitN(tok, "\t", 3)
		if len(parts) < 3 {
			continue
		}
		path := parts[2]
		if path == "" && i+2 < len(toks) {
			path = toks[i+2]
			i += 2
		}
		idx, ok := index[path]
		if !ok || files[idx].Submodule {
			continue
		}
		if parts[0] == "-" {
			files[idx].Binary = true
			continue
		}
		files[idx].Additions, _ = strconv.Atoi(parts[0])
		files[idx].Deletions, _ = strconv.Atoi(parts[1])
	}
	return files
}

// parents returns the parent hashes of a commit.
func (r *Repo) parents(ctx context.Context, rev string) ([]string, error) {
	out, err := r.read(ctx, "rev-list", "--parents", "-n", "1", rev+"^{commit}")
	if err != nil {
		return nil, err
	}
	fields := strings.Fields(string(out))
	if len(fields) == 0 {
		return nil, invalidf("unknown commit %q", rev)
	}
	return fields[1:], nil
}
