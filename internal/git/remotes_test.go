package git

import (
	"errors"
	"testing"
)

func TestManageRemotes(t *testing.T) {
	r := newTestRepo(t)
	origin := t.TempDir()
	r.gitIn(origin, "init", "-q", "--bare", "-b", "main")
	r.commit("base")

	do := func(_ string, err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	refused := func(_ string, err error) {
		t.Helper()
		if !errors.Is(err, ErrInvalid) {
			t.Errorf("err = %v, want ErrInvalid", err)
		}
	}

	do(r.AddRemote(ctx, "origin", " "+origin+"\n"))
	if got := r.git("remote", "get-url", "origin"); got != origin {
		t.Errorf("url = %q, want %q", got, origin)
	}
	do(r.Push(ctx, false))
	do(r.FetchRemote(ctx, "origin"))

	for _, name := range []string{"", "-f", "a b", "a..b", "x\ny"} {
		refused(r.AddRemote(ctx, name, origin))
		refused(r.EditRemote(ctx, "origin", name+"~", ""))
	}
	for _, url := range []string{"", "  ", "--mirror", "a\nb"} {
		refused(r.AddRemote(ctx, "other", url))
	}
	if _, err := r.AddRemote(ctx, "origin", origin); err == nil {
		t.Error("added origin twice")
	}
	// Names no remote has; git fetch would take a path here for a URL.
	refused(r.FetchRemote(ctx, origin))
	refused(r.EditRemote(ctx, "nope", "", origin))
	refused(r.RemoveRemote(ctx, "nope"))
	refused(r.EditRemote(ctx, "origin", "origin", ""))

	// An edit that cannot be done in full changes nothing.
	do(r.AddRemote(ctx, "other", "https://example.com/other.git"))
	refused(r.EditRemote(ctx, "other", "origin", "https://example.com/new.git"))
	refused(r.EditRemote(ctx, "other", "renamed", "--bad"))
	if got := r.git("remote", "get-url", "other"); got != "https://example.com/other.git" {
		t.Errorf("url after refused edits = %q", got)
	}
	do(r.EditRemote(ctx, "other", "fork", "https://me:secret@example.com/new.git"))
	r.git("config", "remote.fork.pushurl", "git@example.com:push.git")

	do(r.EditRemote(ctx, "origin", "upstream", ""))
	if st := must[*Status](t)(r.Status(ctx)); st.Upstream != "upstream/main" {
		t.Errorf("upstream after rename = %q", st.Upstream)
	}

	byName := map[string]Remote{}
	for _, rm := range must[*Refs](t)(r.Refs(ctx)).Remotes {
		byName[rm.Name] = rm
	}
	if rm := byName["upstream"]; len(byName) != 2 || rm.ConfigURL != origin || rm.HasCredentials || len(rm.Branches) != 1 {
		t.Errorf("remotes = %+v", byName)
	}
	if rm := byName["fork"]; rm.ConfigURL != "https://example.com/new.git" || !rm.HasCredentials ||
		rm.PushURL != "example.com/push" {
		t.Errorf("fork = %+v", rm)
	}

	do(r.RemoveRemote(ctx, "upstream"))
	if st := must[*Status](t)(r.Status(ctx)); st.Upstream != "" {
		t.Errorf("upstream after removal = %q", st.Upstream)
	}
	if got := r.git("remote"); got != "fork" {
		t.Errorf("remotes after removal = %q", got)
	}

	// git will not choose between several URLs; the rename must not happen.
	r.git("remote", "set-url", "--add", "fork", "https://example.com/second.git")
	if _, err := r.EditRemote(ctx, "fork", "renamed", "https://example.com/third.git"); err == nil {
		t.Error("changed the URL of a remote with two")
	} else {
		t.Log(err)
	}
	if got := r.git("remote"); got != "fork" {
		t.Errorf("remotes after a failed edit = %q", got)
	}
}

func TestStripCredentials(t *testing.T) {
	for in, want := range map[string]struct {
		url string
		had bool
	}{
		"https://github.com/a/b.git":         {"https://github.com/a/b.git", false},
		"https://user:p@ss@example.com/a@b":  {"https://example.com/a@b", true},
		"https://token@example.com/b.git":    {"https://example.com/b.git", true},
		"https://user:p%zz@example.com":      {"https://example.com", true},
		"ssh://git@example.com:2222/a.git":   {"ssh://git@example.com:2222/a.git", false},
		"ssh://git:secret@example.com/a.git": {"ssh://git@example.com/a.git", true},
		"git@github.com:a/b.git":             {"git@github.com:a/b.git", false},
		"/srv/git/b.git":                     {"/srv/git/b.git", false},
	} {
		if got, had := stripCredentials(in); got != want.url || had != want.had {
			t.Errorf("stripCredentials(%q) = %q, %v, want %q, %v", in, got, had, want.url, want.had)
		}
	}
}
