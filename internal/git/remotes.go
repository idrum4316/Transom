package git

import (
	"context"
	"slices"
	"strings"
)

// AddRemote configures a new remote. It does not contact it; see FetchRemote.
func (r *Repo) AddRemote(ctx context.Context, name, url string) (string, error) {
	if err := r.checkRemoteName(ctx, name); err != nil {
		return "", err
	}
	url, err := checkRemoteURL(url)
	if err != nil {
		return "", err
	}
	return r.write(ctx, nil, "remote", "add", name, url)
}

// EditRemote changes a remote's name, its fetch URL or both; an empty newName
// or url leaves that as it is. Renaming moves its tracking branches and the
// upstreams of local branches along.
func (r *Repo) EditRemote(ctx context.Context, name, newName, url string) (string, error) {
	rename := newName != "" && newName != name
	if !rename && url == "" {
		return "", invalidf("nothing to change")
	}
	names, err := r.remoteNames(ctx)
	if err != nil {
		return "", err
	}
	if !slices.Contains(names, name) {
		return "", invalidf("no remote named %q", name)
	}
	// Everything that can be refused is checked before the first of the two
	// commands, so that an edit is not left half done.
	if rename {
		if err := r.checkRemoteName(ctx, newName); err != nil {
			return "", err
		}
		if slices.Contains(names, newName) {
			return "", invalidf("a remote named %q already exists", newName)
		}
	}
	var out string
	if url != "" {
		if url, err = checkRemoteURL(url); err != nil {
			return "", err
		}
		if out, err = r.write(ctx, nil, "remote", "set-url", name, url); err != nil {
			return "", err
		}
	}
	if rename {
		return r.write(ctx, nil, "remote", "rename", name, newName)
	}
	return out, nil
}

// RemoveRemote forgets a remote, its tracking branches and the upstreams of
// the local branches that track them.
func (r *Repo) RemoveRemote(ctx context.Context, name string) (string, error) {
	if err := r.checkRemoteExists(ctx, name); err != nil {
		return "", err
	}
	return r.write(ctx, nil, "remote", "remove", name)
}

// FetchRemote is Fetch for a single remote.
func (r *Repo) FetchRemote(ctx context.Context, name string) (string, error) {
	// git would take an unknown name for a path or URL to fetch from.
	if err := r.checkRemoteExists(ctx, name); err != nil {
		return "", err
	}
	return r.network(ctx, "fetch", "--prune", name)
}

func (r *Repo) remoteNames(ctx context.Context) ([]string, error) {
	out, err := r.read(ctx, "remote")
	if err != nil {
		return nil, err
	}
	return strings.Fields(string(out)), nil
}

func (r *Repo) checkRemoteExists(ctx context.Context, name string) error {
	names, err := r.remoteNames(ctx)
	if err != nil {
		return err
	}
	if !slices.Contains(names, name) {
		return invalidf("no remote named %q", name)
	}
	return nil
}

// checkRemoteName rejects names git would refuse or mistake for an option.
// Not every git version accepts "--" in git remote, so it is not relied on.
func (r *Repo) checkRemoteName(ctx context.Context, name string) error {
	if strings.HasPrefix(name, "-") {
		return invalidf("%q is not a valid remote name", name)
	}
	if _, err := r.read(ctx, "check-ref-format", "refs/remotes/"+name+"/x"); err != nil {
		return invalidf("%q is not a valid remote name", name)
	}
	return nil
}

// checkRemoteURL trims a URL or path and rejects what cannot be one.
func checkRemoteURL(url string) (string, error) {
	url = strings.TrimSpace(url)
	switch {
	case url == "":
		return "", invalidf("missing url")
	case strings.HasPrefix(url, "-") || strings.ContainsAny(url, "\x00\r\n"):
		return "", invalidf("bad remote URL")
	}
	return url, nil
}

// remoteConfig is what git config has for a remote: the first of its URLs
// and of its push URLs, before any url.<base>.insteadOf is applied.
type remoteConfig struct{ url, pushURL string }

func (r *Repo) remoteConfigs(ctx context.Context) map[string]remoteConfig {
	// This fails when there are none.
	out, err := r.read(ctx, "config", "-z", "--get-regexp", `^remote\..*\.(url|pushurl)$`)
	if err != nil {
		return nil
	}
	return parseRemoteConfigs(string(out))
}

func parseRemoteConfigs(out string) map[string]remoteConfig {
	configs := map[string]remoteConfig{}
	for _, rec := range strings.Split(out, "\x00") {
		key, value, ok := strings.Cut(rec, "\n")
		if !ok {
			continue
		}
		key = strings.TrimPrefix(key, "remote.")
		if name, ok := strings.CutSuffix(key, ".url"); ok {
			c := configs[name]
			if c.url == "" {
				c.url = value
			}
			configs[name] = c
		} else if name, ok := strings.CutSuffix(key, ".pushurl"); ok {
			c := configs[name]
			if c.pushURL == "" {
				c.pushURL = value
			}
			configs[name] = c
		}
	}
	return configs
}

// stripCredentials removes the credentials from a remote URL and reports
// whether it had any. The user name goes too, as it can be an access token,
// except over SSH, where it is part of the address.
func stripCredentials(raw string) (string, bool) {
	scheme, rest, ok := strings.Cut(raw, "://")
	if !ok {
		return raw, false
	}
	host, path := rest, ""
	if i := strings.IndexAny(rest, "/?#"); i >= 0 {
		host, path = rest[:i], rest[i:]
	}
	at := strings.LastIndex(host, "@")
	if at < 0 {
		return raw, false
	}
	user, host := host[:at], host[at+1:]
	if strings.Contains(strings.ToLower(scheme), "ssh") {
		name, _, hasPassword := strings.Cut(user, ":")
		return scheme + "://" + name + "@" + host + path, hasPassword
	}
	return scheme + "://" + host + path, true
}
