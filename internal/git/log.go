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

// GraphView chooses the refs whose history the graph follows.
type GraphView struct {
	// Scope is a Scope constant; empty means ScopeAll.
	Scope string
	// Hide leaves out these branches, remote branches or tags, by full
	// name. A local branch takes the branch it tracks with it, unless a
	// branch still followed tracks that too. A name without refs/ is a
	// local branch's, as clients before full names sent it. ScopeCurrent
	// ignores Hide.
	Hide []string
	// Show adds these branches, remote branches or tags, by full name such
	// as refs/remotes/origin/fix, to the scope.
	Show []string
}

// LogOptions selects a window of history.
type LogOptions struct {
	Limit int
	Skip  int
	// View restricts history to what is reachable from its refs. The zero
	// value follows every branch, remote branch and tag.
	View GraphView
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
	revs, err := r.logRevs(ctx, o.View)
	if err != nil {
		return nil, err
	}
	if revs.empty() {
		return []Commit{}, nil
	}
	if q := strings.TrimSpace(o.Query); q != "" {
		return r.search(ctx, q, revs, o.Limit, !o.SkipPaths)
	}
	args, opts := revs.command([]string{"log", "--date-order", "--decorate=full", "-z", "--format=" + logFormat,
		"-n", strconv.Itoa(o.Limit), "--skip=" + strconv.Itoa(max(o.Skip, 0))}, cmdOpts{})
	out, err := r.readOpts(ctx, opts, args...)
	if err != nil {
		return nil, err
	}
	return parseLog(out), nil
}

// InGraph reports whether a commit is in the history a view follows, so the
// client can tell before paging through that history looking for it.
func (r *Repo) InGraph(ctx context.Context, rev string, v GraphView) (bool, error) {
	if err := checkRev(rev); err != nil {
		return false, err
	}
	revs, err := r.logRevs(ctx, v)
	if err != nil || revs.empty() {
		return false, err
	}
	// This lists the commit unless one of the view's refs reaches it.
	args, opts := revs.not().command([]string{"rev-list", "-n1", rev + "^{commit}"}, cmdOpts{})
	out, err := r.readOpts(ctx, opts, args...)
	if err != nil {
		return false, err
	}
	return strings.TrimSpace(string(out)) == "", nil
}

// manyBranches is how many branches, local and remote, a repository may
// have before its graph starts out on local branches only. Past that, the
// history of every branch at once tends to be too wide to draw: it takes
// as many columns as there are branches with commits close together.
const manyBranches = 50

// defaultScope is the scope a repository's graph starts out with.
func defaultScope(branches int) string {
	if branches > manyBranches {
		return ScopeLocal
	}
	return ScopeAll
}

// graphRef is a branch, remote branch or tag, as logRevs sees it.
type graphRef struct {
	// name is the full ref name.
	name string
	// upstream is the full name of the branch a local branch tracks, which
	// may no longer exist.
	upstream string
	// current marks the branch HEAD is attached to.
	current bool
}

// graphRefs lists branches, remote branches and tags, leaving out symbolic
// remote refs such as origin/HEAD as Refs does.
func (r *Repo) graphRefs(ctx context.Context) ([]graphRef, error) {
	out, err := r.read(ctx, "for-each-ref", "--format=%(refname)%00%(upstream)%00%(HEAD)%00%(symref)",
		"refs/heads", "refs/remotes", "refs/tags")
	if err != nil {
		return nil, err
	}
	var refs []graphRef
	for _, line := range strings.Split(string(out), "\n") {
		f := strings.Split(line, "\x00")
		if len(f) < 4 || (f[3] != "" && strings.HasPrefix(f[0], "refs/remotes/")) {
			continue
		}
		refs = append(refs, graphRef{name: f[0], upstream: f[1], current: f[2] == "*"})
	}
	return refs, nil
}

// revisions are where a log starts. Every branch, remote branch and tag
// is named by options on git's command line. Refs named one by one go to
// git on its standard input instead, as there may be more of them than a
// command line holds: every tag but those a hidden branch has, say. The
// zero value starts nowhere, so there are no commits to show.
type revisions struct {
	// opts go on the command line.
	opts []string
	// refs are full ref names, or HEAD, read from standard input.
	refs []string
}

func (v revisions) empty() bool { return len(v.opts) == 0 && len(v.refs) == 0 }

// not is what reaches none of the commits the revisions reach.
func (v revisions) not() revisions {
	var n revisions
	if len(v.opts) > 0 {
		n.opts = append([]string{"--not"}, v.opts...)
	}
	for _, ref := range v.refs {
		n.refs = append(n.refs, "^"+ref)
	}
	return n
}

// command adds the revisions to a git command's arguments, and their
// standard input to its options. Each call gets its own input, so the
// result runs once.
func (v revisions) command(args []string, o cmdOpts) ([]string, cmdOpts) {
	if len(v.refs) > 0 {
		args = append(args, "--stdin")
		o.stdin = strings.NewReader(strings.Join(v.refs, "\n") + "\n")
	}
	return append(args, v.opts...), o
}

// logRevs works out where a view's log starts.
func (r *Repo) logRevs(ctx context.Context, v GraphView) (revisions, error) {
	scope := v.Scope
	switch scope {
	case "":
		scope = ScopeAll
	case ScopeAll, ScopeLocal, ScopeCurrent, ScopeAuto:
	default:
		return revisions{}, invalidf("bad scope %q", v.Scope)
	}
	for _, ref := range v.Show {
		if !strings.HasPrefix(ref, "refs/") {
			return revisions{}, invalidf("bad ref %q", ref)
		}
		if err := checkRev(ref); err != nil {
			return revisions{}, err
		}
	}
	if scope == ScopeAll && len(v.Hide) == 0 {
		return r.allRevs(ctx)
	}

	refs, err := r.graphRefs(ctx)
	if err != nil {
		return revisions{}, err
	}
	if scope == ScopeAuto {
		branches := 0
		for _, ref := range refs {
			if !strings.HasPrefix(ref.name, "refs/tags/") {
				branches++
			}
		}
		scope = defaultScope(branches)
		if scope == ScopeAll && len(v.Hide) == 0 {
			return r.allRevs(ctx)
		}
	}

	exists := map[string]bool{}
	attached := false
	for _, ref := range refs {
		exists[ref.name] = true
		attached = attached || ref.current
	}
	hidden := map[string]bool{}
	for _, ref := range v.Hide {
		if !strings.HasPrefix(ref, "refs/") {
			ref = "refs/heads/" + ref
		}
		hidden[ref] = true
	}
	// Only refs that exist are passed on: they can vanish between the
	// browser listing them and asking for their history, and nothing else
	// from the request reaches git this way.
	var revs revisions
	added := map[string]bool{}
	add := func(ref string) {
		if exists[ref] && !added[ref] {
			added[ref] = true
			revs.refs = append(revs.refs, ref)
		}
	}
	isLocal := func(ref string) bool { return strings.HasPrefix(ref, "refs/heads/") }

	switch scope {
	case ScopeAll, ScopeLocal:
		for _, ref := range refs {
			if isLocal(ref.name) && !hidden[ref.name] {
				add(ref.name)
				if !hidden[ref.upstream] {
					add(ref.upstream)
				}
			}
		}
		if scope == ScopeAll {
			// Everything else but what is hidden and what hidden branches
			// track; a remote branch a shown branch also tracks is
			// already in.
			tracked := map[string]bool{}
			for _, ref := range refs {
				if isLocal(ref.name) && hidden[ref.name] {
					tracked[ref.upstream] = true
				}
			}
			for _, ref := range refs {
				if !isLocal(ref.name) && !tracked[ref.name] && !hidden[ref.name] {
					add(ref.name)
				}
			}
		}
	case ScopeCurrent:
		for _, ref := range refs {
			if ref.current {
				add(ref.name)
				add(ref.upstream)
			}
		}
	}
	// A detached HEAD is on no branch, but is always shown. An attached one
	// is its branch, which may have been hidden.
	if !attached && r.hasHead(ctx) {
		revs.refs = append(revs.refs, "HEAD")
	}
	for _, ref := range v.Show {
		add(ref)
	}
	return revs, nil
}

// allRevs start from every branch, remote branch and tag, and HEAD; they
// are empty when the repository has no commits.
func (r *Repo) allRevs(ctx context.Context) (revisions, error) {
	opts := []string{"--branches", "--remotes", "--tags"}
	if r.hasHead(ctx) {
		return revisions{opts: append(opts, "HEAD")}, nil
	}
	out, err := r.read(ctx, "for-each-ref", "--count=1", "--format=%(refname)", "refs/heads", "refs/remotes", "refs/tags")
	if err != nil || strings.TrimSpace(string(out)) == "" {
		return revisions{}, err
	}
	return revisions{opts: opts}, nil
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
func (r *Repo) search(ctx context.Context, q string, revs revisions, limit int, paths bool) ([]Commit, error) {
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
			args, opts := revs.command(append([]string{"log", "-n", strconv.Itoa(limit)}, format...), cmdOpts{partial: true})
			args = append(args, "--", ":(icase,glob)**/*"+escapeGlob(q)+"*")
			out, err := r.readOpts(pctx, opts, args...)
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
	args, opts := revs.command(append([]string{"log"}, format...), cmdOpts{})
	err := r.stream(ctx, opts, func(rec string) bool {
		c, ok := parseLogRecord(rec)
		if ok && (strings.HasPrefix(c.Hash, needle) ||
			strings.Contains(strings.ToLower(c.Subject), needle) ||
			strings.Contains(strings.ToLower(c.Author), needle) ||
			strings.Contains(strings.ToLower(c.Email), needle)) {
			matches = append(matches, c)
			seen[c.Hash] = true
		}
		return len(matches) < limit
	}, args...)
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
