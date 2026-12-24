package git

import (
	"context"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// Branch is a local branch.
type Branch struct {
	Name     string `json:"name"`
	Hash     string `json:"hash"`
	Upstream string `json:"upstream,omitempty"`
	Ahead    int    `json:"ahead"`
	Behind   int    `json:"behind"`
	// Gone is set when the configured upstream no longer exists.
	Gone    bool `json:"gone,omitempty"`
	Current bool `json:"current,omitempty"`
	// Merged is set when the branch is fully contained in the default branch.
	Merged  bool   `json:"merged,omitempty"`
	Date    int64  `json:"date"`
	Subject string `json:"subject"`
}

// RemoteBranch is a remote-tracking branch such as origin/main.
type RemoteBranch struct {
	// Name is the short ref name including the remote, e.g. "origin/main".
	Name string `json:"name"`
	// Branch is the name on the remote, e.g. "main".
	Branch  string `json:"branch"`
	Hash    string `json:"hash"`
	Date    int64  `json:"date"`
	Subject string `json:"subject"`
}

// Remote is a configured remote and its tracking branches.
type Remote struct {
	Name string `json:"name"`
	// URL is the fetch URL in display form: no scheme and no credentials.
	// It is empty for a remote that is no longer configured but has left
	// tracking branches behind.
	URL string `json:"url"`
	// ConfigURL is the fetch URL as configured, to edit or copy, but for any
	// credentials in it.
	ConfigURL string `json:"configUrl"`
	// HasCredentials is set when credentials were left out of ConfigURL.
	HasCredentials bool `json:"hasCredentials,omitempty"`
	// PushURL is the URL pushes go to, in display form, when one is
	// configured separately.
	PushURL  string         `json:"pushUrl,omitempty"`
	Branches []RemoteBranch `json:"branches"`
}

// Tag is a tag; Hash is the commit it resolves to.
type Tag struct {
	Name    string `json:"name"`
	Hash    string `json:"hash"`
	Date    int64  `json:"date"`
	Subject string `json:"subject"`
}

// Stash is one entry of the stash list.
type Stash struct {
	Index   int    `json:"index"`
	Ref     string `json:"ref"`
	Hash    string `json:"hash"`
	Message string `json:"message"`
	Date    int64  `json:"date"`
}

// Refs lists everything the sidebar shows.
type Refs struct {
	// Head is the commit HEAD points at, empty in a fresh repository.
	Head string `json:"head"`
	// DefaultBranch is the trunk: the remote's default branch when known.
	DefaultBranch string `json:"defaultBranch"`
	// DefaultScope is the scope the history graph follows until the user
	// picks one: every branch in a small repository, local ones in a big one.
	DefaultScope string   `json:"defaultScope" ts:"GraphScope"`
	Branches     []Branch `json:"branches"`
	Remotes      []Remote `json:"remotes"`
	Tags         []Tag    `json:"tags"`
	Stashes      []Stash  `json:"stashes"`
}

const refFormat = "%(refname)%00%(objectname)%00%(*objectname)%00%(upstream:short)%00" +
	"%(upstream:track,nobracket)%00%(creatordate:unix)%00%(HEAD)%00%(symref)%00%(contents:subject)"

// Refs lists branches, remotes, tags and stashes.
func (r *Repo) Refs(ctx context.Context) (*Refs, error) {
	refs := &Refs{Branches: []Branch{}, Remotes: []Remote{}, Tags: []Tag{}, Stashes: []Stash{}}

	if out, err := r.read(ctx, "rev-parse", "--verify", "--quiet", "HEAD^{commit}"); err == nil {
		refs.Head = strings.TrimSpace(string(out))
	}

	remoteIdx := map[string]int{}
	if out, err := r.read(ctx, "remote", "-v"); err == nil {
		configs := r.remoteConfigs(ctx)
		for _, line := range strings.Split(string(out), "\n") {
			name, rest, ok := strings.Cut(line, "\t")
			if !ok || !strings.HasSuffix(rest, " (fetch)") {
				continue
			}
			if _, seen := remoteIdx[name]; seen {
				continue
			}
			remoteIdx[name] = len(refs.Remotes)
			rm := Remote{
				Name:     name,
				URL:      displayURL(strings.TrimSuffix(rest, " (fetch)")),
				PushURL:  displayURL(configs[name].pushURL),
				Branches: []RemoteBranch{},
			}
			rm.ConfigURL, rm.HasCredentials = stripCredentials(configs[name].url)
			refs.Remotes = append(refs.Remotes, rm)
		}
	}

	out, err := r.read(ctx, "for-each-ref", "--format="+refFormat, "refs/heads", "refs/remotes", "refs/tags")
	if err != nil {
		return nil, err
	}
	for _, line := range strings.Split(string(out), "\n") {
		f := strings.Split(line, "\x00")
		if len(f) < 9 {
			continue
		}
		refname, hash, peeled, upstream, track, dateStr, head, symref, subject := f[0], f[1], f[2], f[3], f[4], f[5], f[6], f[7], f[8]
		date, _ := strconv.ParseInt(dateStr, 10, 64)
		switch {
		case strings.HasPrefix(refname, "refs/heads/"):
			b := Branch{
				Name:     strings.TrimPrefix(refname, "refs/heads/"),
				Hash:     hash,
				Upstream: upstream,
				Current:  head == "*",
				Date:     date,
				Subject:  subject,
			}
			b.Ahead, b.Behind, b.Gone = parseTrack(track)
			refs.Branches = append(refs.Branches, b)
		case strings.HasPrefix(refname, "refs/remotes/"):
			if symref != "" {
				continue // origin/HEAD and friends
			}
			short := strings.TrimPrefix(refname, "refs/remotes/")
			// Remote names may contain slashes, so match the longest one.
			best := ""
			for name := range remoteIdx {
				if strings.HasPrefix(short, name+"/") && len(name) > len(best) {
					best = name
				}
			}
			if best == "" {
				name, _, ok := strings.Cut(short, "/")
				if !ok {
					continue
				}
				best = name
				remoteIdx[name] = len(refs.Remotes)
				refs.Remotes = append(refs.Remotes, Remote{Name: name, Branches: []RemoteBranch{}})
			}
			rm := &refs.Remotes[remoteIdx[best]]
			rm.Branches = append(rm.Branches, RemoteBranch{
				Name:    short,
				Branch:  strings.TrimPrefix(short, best+"/"),
				Hash:    hash,
				Date:    date,
				Subject: subject,
			})
		case strings.HasPrefix(refname, "refs/tags/"):
			t := Tag{Name: strings.TrimPrefix(refname, "refs/tags/"), Hash: hash, Date: date, Subject: subject}
			if peeled != "" {
				t.Hash = peeled
			}
			refs.Tags = append(refs.Tags, t)
		}
	}
	sort.SliceStable(refs.Tags, func(i, j int) bool { return refs.Tags[i].Date > refs.Tags[j].Date })

	refs.DefaultBranch = r.defaultBranch(ctx, refs.Branches)
	branches := len(refs.Branches)
	for _, rm := range refs.Remotes {
		branches += len(rm.Branches)
	}
	refs.DefaultScope = defaultScope(branches)
	if refs.DefaultBranch != "" {
		if out, err := r.read(ctx, "for-each-ref", "--merged=refs/heads/"+refs.DefaultBranch,
			"--format=%(refname)", "refs/heads"); err == nil {
			merged := map[string]bool{}
			for _, line := range strings.Split(string(out), "\n") {
				merged[strings.TrimPrefix(line, "refs/heads/")] = true
			}
			for i := range refs.Branches {
				b := &refs.Branches[i]
				b.Merged = merged[b.Name] && b.Name != refs.DefaultBranch
			}
		}
	}

	refs.Stashes, err = r.stashes(ctx)
	if err != nil {
		return nil, err
	}
	return refs, nil
}

func parseTrack(track string) (ahead, behind int, gone bool) {
	if track == "gone" {
		return 0, 0, true
	}
	for _, part := range strings.Split(track, ", ") {
		kind, n, ok := strings.Cut(part, " ")
		if !ok {
			continue
		}
		v, _ := strconv.Atoi(n)
		switch kind {
		case "ahead":
			ahead = v
		case "behind":
			behind = v
		}
	}
	return ahead, behind, false
}

// defaultBranch picks the trunk: what origin/HEAD points at if there is a
// local branch of that name, then the usual names, then the current branch.
func (r *Repo) defaultBranch(ctx context.Context, branches []Branch) string {
	if len(branches) == 0 {
		return ""
	}
	has := func(name string) bool {
		for _, b := range branches {
			if b.Name == name {
				return true
			}
		}
		return false
	}
	if out, err := r.read(ctx, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"); err == nil {
		if _, name, ok := strings.Cut(strings.TrimSpace(string(out)), "/"); ok && has(name) {
			return name
		}
	}
	for _, name := range []string{"main", "master", "trunk", "develop"} {
		if has(name) {
			return name
		}
	}
	for _, b := range branches {
		if b.Current {
			return b.Name
		}
	}
	return branches[0].Name
}

func (r *Repo) stashes(ctx context.Context) ([]Stash, error) {
	list := []Stash{}
	out, err := r.read(ctx, "stash", "list", "-z", "--format=%H%x1f%gd%x1f%gs%x1f%ct")
	if err != nil {
		return nil, err
	}
	for i, rec := range strings.Split(string(out), "\x00") {
		f := strings.Split(strings.TrimPrefix(rec, "\n"), "\x1f")
		if len(f) < 4 {
			continue
		}
		date, _ := strconv.ParseInt(f[3], 10, 64)
		list = append(list, Stash{Index: i, Ref: f[1], Hash: f[0], Message: stashMessage(f[2]), Date: date})
	}
	return list, nil
}

var stashPrefix = regexp.MustCompile(`^On [^:]+: `)

// stashMessage drops the "On <branch>: " prefix git adds to named stashes.
// Automatic "WIP on <branch>: ..." subjects are kept as they are.
func stashMessage(subject string) string {
	return stashPrefix.ReplaceAllString(subject, "")
}

var scpURL = regexp.MustCompile(`^(?:[^@/]+@)?([^:/]+):(.+)$`)

// displayURL turns a remote URL into "host/path" with no scheme, credentials
// or .git suffix.
func displayURL(raw string) string {
	raw = strings.TrimSpace(raw)
	s := raw
	if u, err := url.Parse(raw); err == nil && u.Scheme != "" && u.Host != "" {
		s = u.Host + u.Path
	} else if m := scpURL.FindStringSubmatch(raw); m != nil && !strings.Contains(raw, "://") {
		s = m[1] + "/" + strings.TrimPrefix(m[2], "/")
	}
	s = strings.TrimSuffix(s, "/")
	return strings.TrimSuffix(s, ".git")
}
