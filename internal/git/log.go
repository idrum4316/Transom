package git

import (
	"context"
	"errors"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Ref is a decoration on a commit.
type Ref struct {
	Name string `json:"name"`
	// Type is "head" (local branch), "remote" or "tag".
	Type string `json:"type" ts:"RefType"`
	// Current marks the branch HEAD is attached to.
	Current bool `json:"current,omitempty"`
}

// Commit is one row of history.
type Commit struct {
	Hash    string   `json:"hash"`
	Parents []string `json:"parents"`
	Author  string   `json:"author"`
	Email   string   `json:"email"`
	// Date is the author date in unix seconds.
	Date    int64  `json:"date"`
	Subject string `json:"subject"`
	Refs    []Ref  `json:"refs,omitempty"`
	// Head is set on the commit HEAD points at.
	Head bool `json:"head,omitempty"`

	commitDate int64
}

// LogOptions selects a window of history.
type LogOptions struct {
	Limit int
	Skip  int
	// Refs restricts history to what is reachable from these full ref
	// names. Empty means every branch, remote branch and tag.
	Refs []string
	// Query switches to search: commits whose subject, author or hash
	// match, plus commits touching a path that matches.
	Query string
	// SkipPaths leaves the path half out of a search, for callers that
	// need an answer while the user is still typing.
	SkipPaths bool
}

const logFormat = "%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%ct%x1f%D%x1f%s"

// Log returns commits newest first, children before parents.
func (r *Repo) Log(ctx context.Context, o LogOptions) ([]Commit, error) {
	if o.Limit <= 0 || o.Limit > 5000 {
		o.Limit = 500
	}
	revs, err := r.logRevs(ctx, o.Refs)
	if err != nil {
		return nil, err
	}
	if revs == nil {
		return []Commit{}, nil
	}
	if q := strings.TrimSpace(o.Query); q != "" {
		return r.search(ctx, q, revs, o.Limit, !o.SkipPaths)
	}
	args := []string{"log", "--date-order", "--decorate=full", "-z", "--format=" + logFormat,
		"-n", strconv.Itoa(o.Limit), "--skip=" + strconv.Itoa(max(o.Skip, 0))}
	out, err := r.read(ctx, append(args, revs...)...)
	if err != nil {
		return nil, err
	}
	return parseLog(out), nil
}

// logRevs builds the revision arguments for a log; nil means the repository
// has no commits to show.
func (r *Repo) logRevs(ctx context.Context, refs []string) ([]string, error) {
	if len(refs) > 0 {
		for _, ref := range refs {
			if !strings.HasPrefix(ref, "refs/") {
				return nil, invalidf("bad ref %q", ref)
			}
			if err := checkRev(ref); err != nil {
				return nil, err
			}
		}
		// Refs can vanish between the browser listing them and asking for
		// their history; drop those instead of failing the whole log.
		args := append([]string{"for-each-ref", "--format=%(refname)"}, refs...)
		out, err := r.read(ctx, args...)
		if err != nil {
			return nil, err
		}
		wanted := map[string]bool{}
		for _, ref := range refs {
			wanted[ref] = true
		}
		var revs []string
		for _, line := range strings.Split(string(out), "\n") {
			if wanted[line] {
				revs = append(revs, line)
			}
		}
		return revs, nil
	}
	revs := []string{"--branches", "--remotes", "--tags"}
	if r.hasHead(ctx) {
		return append(revs, "HEAD"), nil
	}
	out, err := r.read(ctx, "for-each-ref", "--count=1", "--format=%(refname)", "refs/heads", "refs/remotes", "refs/tags")
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(string(out)) == "" {
		return nil, nil
	}
	return revs, nil
}

func parseLog(out []byte) []Commit {
	commits := []Commit{}
	for _, rec := range strings.Split(string(out), "\x00") {
		if c, ok := parseLogRecord(rec); ok {
			commits = append(commits, c)
		}
	}
	return commits
}

// parseLogRecord reads one commit printed with logFormat.
func parseLogRecord(rec string) (Commit, bool) {
	f := strings.SplitN(rec, "\x1f", 8)
	if len(f) < 8 {
		return Commit{}, false
	}
	c := Commit{Hash: f[0], Parents: strings.Fields(f[1]), Author: f[2], Email: f[3], Subject: f[7]}
	c.Date, _ = strconv.ParseInt(f[4], 10, 64)
	c.commitDate, _ = strconv.ParseInt(f[5], 10, 64)
	c.Refs, c.Head = parseDecorations(f[6])
	return c, true
}

// parseDecorations reads the %D placeholder produced with --decorate=full.
func parseDecorations(s string) (refs []Ref, head bool) {
	if s == "" {
		return nil, false
	}
	for _, item := range strings.Split(s, ", ") {
		current := false
		if item == "HEAD" {
			head = true
			continue
		}
		if rest, ok := strings.CutPrefix(item, "HEAD -> "); ok {
			head, current, item = true, true, rest
		}
		switch {
		case strings.HasPrefix(item, "tag: refs/tags/"):
			refs = append(refs, Ref{Name: strings.TrimPrefix(item, "tag: refs/tags/"), Type: RefTag})
		case strings.HasPrefix(item, "refs/heads/"):
			refs = append(refs, Ref{Name: strings.TrimPrefix(item, "refs/heads/"), Type: RefHead, Current: current})
		case strings.HasPrefix(item, "refs/remotes/"):
			name := strings.TrimPrefix(item, "refs/remotes/")
			if strings.HasSuffix(name, "/HEAD") {
				continue
			}
			refs = append(refs, Ref{Name: name, Type: RefRemote})
		}
	}
	return refs, head
}

// pathSearchBudget bounds the path half of a search. Finding commits by path
// means diffing every commit's tree, which takes seconds on a long history.
const pathSearchBudget = 3 * time.Second

// search finds commits by metadata and, when paths is set, by touched path.
func (r *Repo) search(ctx context.Context, q string, revs []string, limit int, paths bool) ([]Commit, error) {
	format := []string{"--decorate=full", "-z", "--format=" + logFormat}

	// The path search runs alongside. It asks for no particular order, so
	// git prints matches as it finds them, newest first; when the budget
	// runs out, the matches so far are the recent ones and are kept.
	pctx, stopPaths := context.WithTimeout(ctx, pathSearchBudget)
	defer stopPaths()
	pathMatches := make(chan []Commit, 1)
	if !paths {
		pathMatches <- nil
	} else {
		go func() {
			args := append([]string{"log", "-n", strconv.Itoa(limit)}, format...)
			args = append(append(args, revs...), "--", ":(icase,glob)**/*"+escapeGlob(q)+"*")
			out, err := r.readOpts(pctx, cmdOpts{partial: true}, args...)
			found := parseLog(out)
			switch {
			case err == nil:
			case errors.Is(err, errTruncated):
				// The last record may have been cut off mid-way.
				if n := len(found); n > 0 {
					found = found[:n-1]
				}
			default:
				found = nil
			}
			pathMatches <- found
		}()
	}

	needle := strings.ToLower(q)
	seen := map[string]bool{}
	matches := []Commit{}
	err := r.stream(ctx, func(rec string) bool {
		c, ok := parseLogRecord(rec)
		if ok && (strings.HasPrefix(c.Hash, needle) ||
			strings.Contains(strings.ToLower(c.Subject), needle) ||
			strings.Contains(strings.ToLower(c.Author), needle) ||
			strings.Contains(strings.ToLower(c.Email), needle)) {
			matches = append(matches, c)
			seen[c.Hash] = true
		}
		return len(matches) < limit
	}, append(append([]string{"log"}, format...), revs...)...)
	if err != nil {
		return nil, err
	}
	if len(matches) >= limit {
		// Already a full page; do not make the user wait for more.
		stopPaths()
	}
	for _, c := range <-pathMatches {
		if !seen[c.Hash] {
			matches = append(matches, c)
			seen[c.Hash] = true
		}
	}

	sort.SliceStable(matches, func(i, j int) bool { return matches[i].commitDate > matches[j].commitDate })
	if len(matches) > limit {
		matches = matches[:limit]
	}
	return matches, nil
}

func escapeGlob(s string) string {
	var b strings.Builder
	for _, r := range s {
		switch r {
		case '\\', '*', '?', '[', ']':
			b.WriteByte('\\')
		}
		b.WriteRune(r)
	}
	return b.String()
}
