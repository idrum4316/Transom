package git

import (
	"context"
	"errors"
	"strconv"
	"strings"
)

// Comparison is what differs between two revisions: From, the older or
// receiving side, and To. Files is the difference between the trees of Base
// and To.
type Comparison struct {
	// From and To are the commits the two revisions resolved to.
	From string `json:"from"`
	To   string `json:"to"`
	// Mode is how they were compared. It is direct when what was asked for
	// is not possible: from a merge base there is none of, or a range that
	// does not lead from From to To.
	Mode string `json:"mode" ts:"CompareMode"`
	// Base is the old side of the file changes: a commit, or the empty tree
	// when a range starts at a root commit.
	Base string `json:"base"`
	// Ahead counts the commits in To's history that are not in From's. In a
	// range, From's own commit counts too.
	Ahead int `json:"ahead"`
	// Behind counts the commits in From's history that are not in To's.
	Behind int `json:"behind"`
	// AheadCommits and BehindCommits list those commits, newest first, up
	// to a few hundred of each.
	AheadCommits  []Commit     `json:"aheadCommits"`
	BehindCommits []Commit     `json:"behindCommits"`
	Files         []FileChange `json:"files"`
	Additions     int          `json:"additions"`
	Deletions     int          `json:"deletions"`
}

// maxComparedCommits bounds each list of commits in a Comparison.
const maxComparedCommits = 500

// Compare reports what differs between two revisions. mode is a Compare
// constant; empty means CompareMergeBase.
func (r *Repo) Compare(ctx context.Context, from, to, mode string) (*Comparison, error) {
	switch mode {
	case "":
		mode = CompareMergeBase
	case CompareMergeBase, CompareDirect, CompareRange:
	default:
		return nil, invalidf("unknown comparison mode %q", mode)
	}
	c := &Comparison{Mode: mode}
	var err error
	if c.From, err = r.resolveCommit(ctx, from); err != nil {
		return nil, err
	}
	if c.To, err = r.resolveCommit(ctx, to); err != nil {
		return nil, err
	}
	mergeBase, err := r.mergeBase(ctx, c.From, c.To)
	if err != nil {
		return nil, err
	}

	c.Base = c.From
	// The commits listed are those that Base's side does not have, which in
	// a range that starts at a root commit is no side at all.
	exclude := c.From
	switch {
	case mode == CompareMergeBase && mergeBase != "":
		c.Base = mergeBase
	case mode == CompareRange && mergeBase == c.From:
		parents, err := r.parents(ctx, c.From)
		if err != nil {
			return nil, err
		}
		if len(parents) > 0 {
			c.Base, exclude = parents[0], parents[0]
		} else {
			c.Base, exclude = r.emptyTreeHash(ctx), ""
		}
	default:
		c.Mode = CompareDirect
	}

	if c.Ahead, c.AheadCommits, err = r.commitsBeyond(ctx, exclude, c.To); err != nil {
		return nil, err
	}
	if c.Behind, c.BehindCommits, err = r.commitsBeyond(ctx, c.To, c.From); err != nil {
		return nil, err
	}
	if c.Files, c.Additions, c.Deletions, err = r.changedFiles(ctx, c.Base, c.To); err != nil {
		return nil, err
	}
	return c, nil
}

// resolveCommit returns the hash of the commit a revision names.
func (r *Repo) resolveCommit(ctx context.Context, rev string) (string, error) {
	if err := checkRev(rev); err != nil {
		return "", err
	}
	out, err := r.read(ctx, "rev-parse", "--verify", "--quiet", rev+"^{commit}")
	if err != nil {
		var ge *Error
		if errors.As(err, &ge) {
			return "", invalidf("no branch, tag or commit is named %q", rev)
		}
		return "", err
	}
	hash := strings.TrimSpace(string(out))
	// "^main" verifies too, as a revision to leave out.
	if strings.HasPrefix(hash, "^") {
		return "", invalidf("bad revision %q", rev)
	}
	return hash, nil
}

// mergeBase returns the best common ancestor of two commits, or "" when
// their histories are unrelated.
func (r *Repo) mergeBase(ctx context.Context, a, b string) (string, error) {
	out, err := r.readOpts(ctx, cmdOpts{okExit: []int{1}}, "merge-base", a, b)
	return strings.TrimSpace(string(out)), err
}

// commitsBeyond counts and lists the commits in tip's history that are not
// in exclude's. An empty exclude leaves none out.
func (r *Repo) commitsBeyond(ctx context.Context, exclude, tip string) (int, []Commit, error) {
	revs := []string{tip}
	if exclude != "" {
		revs = append(revs, "^"+exclude)
	}
	out, err := r.read(ctx, append([]string{"log", "--date-order", "--decorate=full", "-z", "--format=" + logFormat,
		"-n", strconv.Itoa(maxComparedCommits)}, revs...)...)
	if err != nil {
		return 0, nil, err
	}
	commits := parseLog(out)
	if len(commits) < maxComparedCommits {
		return len(commits), commits, nil
	}
	out, err = r.read(ctx, append([]string{"rev-list", "--count"}, revs...)...)
	if err != nil {
		return 0, nil, err
	}
	n, err := strconv.Atoi(strings.TrimSpace(string(out)))
	return n, commits, err
}
