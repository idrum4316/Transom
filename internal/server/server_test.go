package server

import (
	"context"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"

	"transom/internal/git"
)

const testToken = "s3cret-token"

type fixture struct {
	t    *testing.T
	srv  *httptest.Server
	s    *server
	repo string
	id   string
}

// newFixture serves one scratch repository. An empty token turns
// authentication off.
func newFixture(t *testing.T, token string) *fixture {
	t.Helper()
	if _, err := exec.LookPath("git"); err != nil {
		t.Skip("git is not installed")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("XDG_CONFIG_HOME", filepath.Join(home, ".config"))
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	for _, kv := range []string{"GIT_AUTHOR_NAME=T", "GIT_AUTHOR_EMAIL=t@example.com", "GIT_COMMITTER_NAME=T", "GIT_COMMITTER_EMAIL=t@example.com"} {
		k, v, _ := strings.Cut(kv, "=")
		t.Setenv(k, v)
	}

	repo := filepath.Join(t.TempDir(), "my repo")
	if err := os.MkdirAll(repo, 0o755); err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) {
		cmd := exec.Command("git", args...)
		cmd.Dir = repo
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
	}
	run("init", "-q", "-b", "main")
	if err := os.WriteFile(filepath.Join(repo, "a.txt"), []byte("one\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	run("add", "-A")
	run("commit", "-q", "-m", "base")

	state, err := LoadState(filepath.Join(t.TempDir(), "state", "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	reg := NewRegistry(state)
	info, err := reg.Add(context.Background(), repo)
	if err != nil {
		t.Fatal(err)
	}
	assets := fstest.MapFS{
		"index.html":       {Data: []byte("<!doctype html><title>app</title>")},
		"assets/app-1a.js": {Data: []byte("console.log('app')")},

		"assets/inter-latin-opsz-normal-2b.woff2":          {Data: []byte("font")},
		"assets/inter-latin-ext-opsz-normal-3c.woff2":      {Data: []byte("font")},
		"assets/jetbrains-mono-latin-wght-normal-4d.woff2": {Data: []byte("font")},
	}
	s := newServer(Options{Registry: reg, Token: token, Assets: assets, DefaultRepo: info.ID, Version: "test"})
	srv := httptest.NewServer(s.handler())
	t.Cleanup(srv.Close)
	return &fixture{t: t, srv: srv, s: s, repo: repo, id: info.ID}
}

type reqOpt func(*http.Request)

func bearer(r *http.Request)    { r.Header.Set("Authorization", "Bearer "+testToken) }
func header(k, v string) reqOpt { return func(r *http.Request) { r.Header.Set(k, v) } }
func host(name string) reqOpt   { return func(r *http.Request) { r.Host = name } }
func cookie(name, value string) reqOpt {
	return func(r *http.Request) { r.AddCookie(&http.Cookie{Name: name, Value: value}) }
}

// do sends a request without following redirects and returns the status,
// the body and the response for header checks.
func (f *fixture) do(method, path, body string, opts ...reqOpt) (int, string, *http.Response) {
	f.t.Helper()
	req, err := http.NewRequest(method, f.srv.URL+path, strings.NewReader(body))
	if err != nil {
		f.t.Fatal(err)
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	for _, o := range opts {
		o(req)
	}
	client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		f.t.Fatal(err)
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(data), res
}

func TestAuthentication(t *testing.T) {
	f := newFixture(t, testToken)

	if code, body, _ := f.do("GET", "/api/meta", ""); code != http.StatusUnauthorized || !strings.Contains(body, "authentication required") {
		t.Errorf("API without token: %d %s", code, body)
	}
	if code, body, _ := f.do("GET", "/", ""); code != http.StatusUnauthorized || !strings.Contains(body, "Access token") {
		t.Errorf("page without token should be the sign-in form: %d", code)
	}
	if code, _, _ := f.do("GET", "/api/meta", "", header("Authorization", "Bearer wrong")); code != http.StatusUnauthorized {
		t.Errorf("wrong bearer token: %d", code)
	}
	if code, _, _ := f.do("GET", "/api/meta", "", bearer); code != http.StatusOK {
		t.Errorf("bearer token: %d", code)
	}

	// The startup URL trades ?token= for a cookie and cleans the address.
	code, _, res := f.do("GET", "/r/x/history?token="+testToken+"&commit=abc", "")
	if code != http.StatusSeeOther || res.Header.Get("Location") != "/r/x/history?commit=abc" {
		t.Fatalf("token URL: %d → %q", code, res.Header.Get("Location"))
	}
	var session *http.Cookie
	for _, c := range res.Cookies() {
		if c.Name == cookieName {
			session = c
		}
	}
	if session == nil || !session.HttpOnly || session.SameSite != http.SameSiteLaxMode {
		t.Fatalf("session cookie = %+v", session)
	}
	if code, _, _ := f.do("GET", "/api/meta", "", cookie(cookieName, session.Value)); code != http.StatusOK {
		t.Errorf("cookie: %d", code)
	}
	if code, _, _ := f.do("GET", "/?token=wrong", ""); code != http.StatusUnauthorized {
		t.Errorf("wrong token in URL: %d", code)
	}
	// A token in an API URL is not honoured: it would end up in logs.
	if code, _, _ := f.do("GET", "/api/meta?token="+testToken, ""); code != http.StatusUnauthorized {
		t.Errorf("token in API URL: %d", code)
	}

	// The sign-in form.
	form := func(token string) (int, *http.Response) {
		req, _ := http.NewRequest("POST", f.srv.URL+"/login", strings.NewReader("token="+token))
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		client := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		return res.StatusCode, res
	}
	if code, res := form(testToken); code != http.StatusSeeOther || len(res.Cookies()) == 0 {
		t.Errorf("sign in: %d cookies=%d", code, len(res.Cookies()))
	}
	if code, res := form("nope"); code != http.StatusUnauthorized || len(res.Cookies()) != 0 {
		t.Errorf("failed sign in: %d cookies=%d", code, len(res.Cookies()))
	}
}

func TestSignInPageFonts(t *testing.T) {
	f := newFixture(t, testToken)
	const sans, mono = "/assets/inter-latin-opsz-normal-2b.woff2", "/assets/jetbrains-mono-latin-wght-normal-4d.woff2"

	_, page, _ := f.do("GET", "/", "")
	for _, url := range []string{sans, mono} {
		if !strings.Contains(page, "url("+url+")") {
			t.Errorf("sign-in page does not load %s", url)
		}
	}
	// The page's own fonts load before signing in; nothing else does.
	for path, want := range map[string]int{
		sans: http.StatusOK,
		mono: http.StatusOK,
		"/assets/inter-latin-ext-opsz-normal-3c.woff2": http.StatusUnauthorized,
		"/assets/app-1a.js":                            http.StatusUnauthorized,
	} {
		if code, _, _ := f.do("GET", path, ""); code != want {
			t.Errorf("GET %s without a token: %d, want %d", path, code, want)
		}
	}
	if code, _, _ := f.do("POST", sans, ""); code == http.StatusOK {
		t.Errorf("POST %s without a token was let through", sans)
	}
}

func TestCrossSiteWritesAreRefused(t *testing.T) {
	f := newFixture(t, testToken)
	action := "/api/repos/" + f.id + "/stage"

	// Even with a valid session, another site must not be able to write.
	if code, _, _ := f.do("POST", action, `{"all":true}`, bearer, header("Origin", "https://evil.example")); code != http.StatusForbidden {
		t.Errorf("cross-origin POST: %d, want 403", code)
	}
	if code, _, _ := f.do("POST", action, `{"all":true}`, bearer, header("Sec-Fetch-Site", "cross-site")); code != http.StatusForbidden {
		t.Errorf("cross-site POST: %d, want 403", code)
	}
	if code, body, _ := f.do("POST", action, `{"all":true}`, bearer, header("Origin", f.srv.URL)); code != http.StatusOK {
		t.Errorf("same-origin POST: %d %s", code, body)
	}
}

func TestHostCheckWithoutAuthentication(t *testing.T) {
	f := newFixture(t, "")
	// Reached through a rebound DNS name, the Host header gives it away.
	if code, _, _ := f.do("GET", "/api/meta", "", host("evil.example:7420")); code != http.StatusForbidden {
		t.Errorf("unknown host: %d, want 403", code)
	}
	for _, h := range []string{"localhost:7420", "127.0.0.1:7420", "[::1]:7420", "dev.localhost"} {
		if code, _, _ := f.do("GET", "/api/meta", "", host(h)); code != http.StatusOK {
			t.Errorf("host %s: %d, want 200", h, code)
		}
	}
}

func TestAPI(t *testing.T) {
	f := newFixture(t, "")
	get := func(path string, v any) {
		t.Helper()
		code, body, _ := f.do("GET", path, "")
		if code != http.StatusOK {
			t.Fatalf("GET %s: %d %s", path, code, body)
		}
		if err := json.Unmarshal([]byte(body), v); err != nil {
			t.Fatalf("GET %s: %v in %s", path, err, body)
		}
	}
	base := "/api/repos/" + f.id

	var meta struct {
		Version     string
		DefaultRepo string
		Repos       []RepoInfo
	}
	get("/api/meta", &meta)
	// A space in the directory name must not leak into the id used in URLs.
	if meta.DefaultRepo != "my-repo" || len(meta.Repos) != 1 || meta.Repos[0].Name != "my repo" {
		t.Errorf("meta = %+v", meta)
	}

	if err := os.WriteFile(filepath.Join(f.repo, "a.txt"), []byte("one\ntwo\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	var status struct {
		Branch string
		Files  []struct{ Path, Unstaged, Staged string }
	}
	get(base+"/status", &status)
	if status.Branch != "main" || len(status.Files) != 1 || status.Files[0].Unstaged != "modified" {
		t.Errorf("status = %+v", status)
	}

	var diff struct {
		Additions int
		Hunks     []struct{ Lines []struct{ Kind, Text string } }
	}
	get(base+"/diff?scope=unstaged&path=a.txt", &diff)
	if diff.Additions != 1 || len(diff.Hunks) != 1 {
		t.Errorf("diff = %+v", diff)
	}

	if code, body, _ := f.do("POST", base+"/stage", `{"paths":["a.txt"]}`); code != http.StatusOK {
		t.Fatalf("stage: %d %s", code, body)
	}
	if code, body, _ := f.do("POST", base+"/commit", `{"message":"second"}`); code != http.StatusOK {
		t.Fatalf("commit: %d %s", code, body)
	}
	var log []struct{ Subject string }
	get(base+"/log?limit=10", &log)
	if len(log) != 2 || log[0].Subject != "second" {
		t.Errorf("log = %+v", log)
	}

	var cmp struct {
		Base, To, Mode string
		Ahead          int
		Files          []struct{ Path string }
	}
	get(base+"/compare?from=main~1&to=refs/heads/main&mode=direct", &cmp)
	if cmp.Mode != "direct" || cmp.Ahead != 1 || len(cmp.Files) != 1 || cmp.Files[0].Path != "a.txt" {
		t.Errorf("compare = %+v", cmp)
	}
	// Reversed, so that only honouring base can give a deletion.
	get(base+"/diff?path=a.txt&base="+cmp.To+"&commit="+cmp.Base, &diff)
	if diff.Additions != 0 || len(diff.Hunks) != 1 {
		t.Errorf("diff against a base = %+v", diff)
	}

	// Errors: bad input is 400, git's refusal 422, unknown things 404.
	checks := []struct {
		method, path, body string
		want               int
	}{
		{"GET", base + "/diff?scope=unstaged&path=../../etc/passwd", "", http.StatusBadRequest},
		{"GET", base + "/compare?from=main", "", http.StatusBadRequest},
		{"GET", base + "/compare?from=main&to=no-such-branch", "", http.StatusBadRequest},
		{"GET", base + "/compare?from=main&to=--all", "", http.StatusBadRequest},
		{"GET", base + "/compare?from=main&to=main&mode=sideways", "", http.StatusBadRequest},
		{"GET", base + "/diff?commit=main&base=--output=x&path=a.txt", "", http.StatusBadRequest},
		{"POST", base + "/commit", `{"message":""}`, http.StatusBadRequest},
		{"POST", base + "/commit", `{not json`, http.StatusBadRequest},
		{"POST", base + "/frobnicate", `{}`, http.StatusBadRequest},
		// Each action takes only its own fields, and required ones must be there.
		{"POST", base + "/stash-drop", `{}`, http.StatusBadRequest},
		{"POST", base + "/stash-drop", ``, http.StatusBadRequest},
		{"POST", base + "/stash-pop", `{"index":null}`, http.StatusBadRequest},
		{"POST", base + "/stage", `{}`, http.StatusBadRequest},
		{"POST", base + "/stage", `{"paths":["a.txt"],"all":true}`, http.StatusBadRequest},
		{"POST", base + "/stage", `{"paths":["a.txt"],"force":true}`, http.StatusBadRequest},
		{"POST", base + "/commit", `{}`, http.StatusBadRequest},
		{"POST", base + "/commit", `{"message":1}`, http.StatusBadRequest},
		{"POST", base + "/commit", `{"message":"x"} {}`, http.StatusBadRequest},
		{"POST", base + "/checkout", `{"ref":"main"}`, http.StatusBadRequest},
		{"POST", base + "/reset", `{"ref":"HEAD"}`, http.StatusBadRequest},
		{"POST", base + "/merge", `{}`, http.StatusBadRequest},
		{"POST", base + "/fetch", `{"all":true}`, http.StatusBadRequest},
		{"POST", base + "/checkout", `{"ref":"no-such-branch","kind":"branch"}`, http.StatusUnprocessableEntity},
		{"GET", "/api/repos/unknown/status", "", http.StatusNotFound},
		{"GET", "/api/nope", "", http.StatusNotFound},
	}
	for _, c := range checks {
		code, body, _ := f.do(c.method, c.path, c.body)
		if code != c.want || !strings.Contains(body, `"error"`) {
			t.Errorf("%s %s %s: %d %s, want %d with an error message", c.method, c.path, c.body, code, body, c.want)
		}
	}
}

// GET submodules gives an empty list, not null, when there are none, and
// each submodule's entry in .gitmodules and checked-out commit once added.
func TestSubmodulesAPI(t *testing.T) {
	f := newFixture(t, "")
	list := func() string {
		t.Helper()
		code, body, _ := f.do("GET", "/api/repos/"+f.id+"/submodules", "")
		if code != http.StatusOK {
			t.Fatalf("GET submodules: %d %s", code, body)
		}
		return body
	}
	if got := list(); got != "[]" {
		t.Errorf("no submodules: %s, want []", got)
	}

	run := func(dir string, args ...string) string {
		t.Helper()
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("git %v: %v\n%s", args, err, out)
		}
		return strings.TrimSpace(string(out))
	}
	src := t.TempDir()
	run(src, "init", "-q", "-b", "main")
	run(src, "commit", "-q", "--allow-empty", "-m", "lib")
	lib := run(src, "rev-parse", "HEAD")
	// Git refuses to clone a local path for a submodule unless told to.
	run(f.repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", src, "vendor/my lib")

	var got []git.Submodule
	if err := json.Unmarshal([]byte(list()), &got); err != nil {
		t.Fatal(err)
	}
	want := []git.Submodule{{Path: "vendor/my lib", Name: "vendor/my lib", URL: src, Registered: true, Recorded: lib, Head: lib}}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("submodules = %+v, want %+v", got, want)
	}
}

// A failure the client handles specially carries a code beside git's message.
func TestErrorCode(t *testing.T) {
	f := newFixture(t, "")
	base := "/api/repos/" + f.id
	post := func(action, body string) (int, ErrorResponse) {
		t.Helper()
		code, resp, _ := f.do("POST", base+"/"+action, body)
		var e ErrorResponse
		if code != http.StatusOK {
			if err := json.Unmarshal([]byte(resp), &e); err != nil {
				t.Fatalf("%s: %v in %s", action, err, resp)
			}
		}
		return code, e
	}
	if err := os.WriteFile(filepath.Join(f.repo, "side.txt"), []byte("side\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, step := range [][2]string{
		{"branch", `{"name":"side","checkout":true}`},
		{"stage", `{"all":true}`},
		{"commit", `{"message":"only on side"}`},
		{"checkout", `{"ref":"main","kind":"branch"}`},
	} {
		if code, e := post(step[0], step[1]); code != http.StatusOK {
			t.Fatalf("%s: %d %+v", step[0], code, e)
		}
	}
	code, e := post("branch-delete", `{"name":"side"}`)
	if code != http.StatusUnprocessableEntity || e.Code != git.CodeBranchNotMerged || e.Error == "" {
		t.Errorf("deleting an unmerged branch: %d %+v, want 422 with code %s", code, e, git.CodeBranchNotMerged)
	}
	code, e = post("checkout", `{"ref":"no-such-branch","kind":"branch"}`)
	if code != http.StatusUnprocessableEntity || e.Code != "" || e.Error == "" {
		t.Errorf("other git failure: %d %+v, want 422 without a code", code, e)
	}
}

func TestStageLinesAPI(t *testing.T) {
	f := newFixture(t, "")
	base := "/api/repos/" + f.id
	index := func() string {
		t.Helper()
		cmd := exec.Command("git", "cat-file", "blob", ":a.txt")
		cmd.Dir = f.repo
		out, err := cmd.Output()
		if err != nil {
			t.Fatal(err)
		}
		return string(out)
	}
	version := func(scope string) string {
		t.Helper()
		code, body, _ := f.do("GET", base+"/diff?scope="+scope+"&path=a.txt", "")
		var d struct{ Version string }
		if code != http.StatusOK || json.Unmarshal([]byte(body), &d) != nil || d.Version == "" {
			t.Fatalf("diff: %d %s", code, body)
		}
		return d.Version
	}
	if err := os.WriteFile(filepath.Join(f.repo, "a.txt"), []byte("zero\none\ntwo\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	v := version("unstaged")
	if code, body, _ := f.do("POST", base+"/stage-lines", `{"path":"a.txt","version":"`+v+`","new":[3]}`); code != http.StatusOK {
		t.Fatalf("stage-lines: %d %s", code, body)
	}
	if got := index(); got != "one\ntwo\n" {
		t.Errorf("index after stage-lines = %q", got)
	}
	// The diff those numbers came from is gone now.
	if code, body, _ := f.do("POST", base+"/stage-lines", `{"path":"a.txt","version":"`+v+`","new":[1]}`); code != http.StatusConflict || !strings.Contains(body, "changed") {
		t.Errorf("stale stage-lines: %d %s, want 409", code, body)
	}

	v = version("staged")
	if code, body, _ := f.do("POST", base+"/unstage-lines", `{"path":"a.txt","oldPath":"","version":"`+v+`","new":[2]}`); code != http.StatusOK {
		t.Fatalf("unstage-lines: %d %s", code, body)
	}
	if got := index(); got != "one\n" {
		t.Errorf("index after unstage-lines = %q", got)
	}

	for _, c := range []struct{ action, body string }{
		{"stage-lines", `{"version":"x","new":[1]}`},
		{"stage-lines", `{"path":"a.txt","new":[1]}`},
		{"stage-lines", `{"path":"a.txt","version":"x"}`},
		{"stage-lines", `{"path":"a.txt","version":"x","new":["1"]}`},
		{"stage-lines", `{"path":"a.txt","version":"x","new":[1],"oldPath":"b.txt"}`},
		{"unstage-lines", `{"path":"a.txt","version":"x","new":[1],"all":true}`},
	} {
		if code, body, _ := f.do("POST", base+"/"+c.action, c.body); code != http.StatusBadRequest {
			t.Errorf("%s %s: %d %s, want 400", c.action, c.body, code, body)
		}
	}
}

func TestDiscardLinesAPI(t *testing.T) {
	f := newFixture(t, "")
	base := "/api/repos/" + f.id
	name := filepath.Join(f.repo, "a.txt")
	if err := os.WriteFile(name, []byte("zero\none\ntwo\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	code, body, _ := f.do("GET", base+"/diff?scope=unstaged&path=a.txt", "")
	var d struct{ Version string }
	if code != http.StatusOK || json.Unmarshal([]byte(body), &d) != nil || d.Version == "" {
		t.Fatalf("diff: %d %s", code, body)
	}
	if code, body, _ := f.do("POST", base+"/discard-lines", `{"path":"a.txt","version":"`+d.Version+`","new":[3]}`); code != http.StatusOK {
		t.Fatalf("discard-lines: %d %s", code, body)
	}
	if got, err := os.ReadFile(name); err != nil || string(got) != "zero\none\n" {
		t.Errorf("work tree after discard-lines = %q, %v", got, err)
	}
	if code, body, _ := f.do("POST", base+"/discard-lines", `{"path":"a.txt","version":"`+d.Version+`","new":[1]}`); code != http.StatusConflict {
		t.Errorf("stale discard-lines: %d %s, want 409", code, body)
	}
	if code, body, _ := f.do("POST", base+"/discard-lines", `{"path":"a.txt","version":"x","new":[1],"oldPath":"b.txt"}`); code != http.StatusBadRequest {
		t.Errorf("discard-lines with oldPath: %d %s, want 400", code, body)
	}
}

func TestStashDropNeedsIndex(t *testing.T) {
	f := newFixture(t, "")
	base := "/api/repos/" + f.id
	if err := os.WriteFile(filepath.Join(f.repo, "a.txt"), []byte("changed\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if code, body, _ := f.do("POST", base+"/stash", `{"message":"keep me"}`); code != http.StatusOK {
		t.Fatalf("stash: %d %s", code, body)
	}
	stashes := func() string {
		t.Helper()
		cmd := exec.Command("git", "stash", "list")
		cmd.Dir = f.repo
		out, err := cmd.Output()
		if err != nil {
			t.Fatal(err)
		}
		return string(out)
	}

	// Without an index nothing is dropped, rather than the newest stash.
	for _, body := range []string{`{}`, ``} {
		if code, resp, _ := f.do("POST", base+"/stash-drop", body); code != http.StatusBadRequest || !strings.Contains(resp, "missing index") {
			t.Errorf("stash-drop %q: %d %s, want 400 missing index", body, code, resp)
		}
	}
	if !strings.Contains(stashes(), "keep me") {
		t.Fatal("stash-drop without an index dropped a stash")
	}
	if code, body, _ := f.do("POST", base+"/stash-drop", `{"index":0}`); code != http.StatusOK {
		t.Fatalf("stash-drop index 0: %d %s", code, body)
	}
	if list := stashes(); list != "" {
		t.Errorf("stash list after drop = %q", list)
	}
}

func TestRemotesAPI(t *testing.T) {
	f := newFixture(t, "")
	base := "/api/repos/" + f.id
	for _, step := range []struct {
		action, body string
		code         int
	}{
		{"remote-add", `{"name":"origin"}`, http.StatusBadRequest},
		{"remote-add", `{"name":"origin","url":"https://me:s3cret@example.com/a.git"}`, http.StatusOK},
		{"remote-add", `{"name":"origin","url":"https://example.com/b.git"}`, http.StatusUnprocessableEntity},
		{"remote-edit", `{"newName":"up"}`, http.StatusBadRequest},
		{"remote-edit", `{"name":"origin","newName":"up"}`, http.StatusOK},
		{"remote-remove", `{}`, http.StatusBadRequest},
	} {
		if code, body, _ := f.do("POST", base+"/"+step.action, step.body); code != step.code {
			t.Errorf("%s %s: %d %s, want %d", step.action, step.body, code, body, step.code)
		}
	}
	_, refs, _ := f.do("GET", base+"/refs", "")
	if !strings.Contains(refs, `"configUrl":"https://example.com/a.git"`) || strings.Contains(refs, "s3cret") {
		t.Errorf("refs = %s", refs)
	}
	if code, body, _ := f.do("POST", base+"/remote-remove", `{"name":"up"}`); code != http.StatusOK {
		t.Errorf("remote-remove: %d %s", code, body)
	}
}

// The client names every action in ActionBodies; a name only one side knows
// would fail at runtime.
func TestActionNamesMatchClient(t *testing.T) {
	src, err := os.ReadFile(filepath.Join("..", "..", "web", "src", "api", "actions.ts"))
	if err != nil {
		t.Fatal(err)
	}
	_, rest, ok := strings.Cut(string(src), "export interface ActionBodies {")
	block, _, ok2 := strings.Cut(rest, "\n}")
	if !ok || !ok2 {
		t.Fatal("ActionBodies interface not found in web/src/api/actions.ts")
	}
	client := map[string]bool{}
	for _, m := range regexp.MustCompile(`(?m)^  '?([a-z-]+)'?\??:`).FindAllStringSubmatch(block, -1) {
		client[m[1]] = true
	}
	for name := range actions {
		if !client[name] {
			t.Errorf("action %q is missing from ActionBodies", name)
		}
	}
	for name := range client {
		if actions[name] == nil {
			t.Errorf("ActionBodies has %q, which the server does not know", name)
		}
	}

	// Both sides must agree on which actions answer with a job.
	m := regexp.MustCompile(`export const jobActions = \[([^\]]*)\]`).FindStringSubmatch(string(src))
	if m == nil {
		t.Fatal("jobActions not found in web/src/api/actions.ts")
	}
	clientJobs := map[string]bool{}
	for _, q := range regexp.MustCompile(`'([a-z-]+)'`).FindAllStringSubmatch(m[1], -1) {
		clientJobs[q[1]] = true
	}
	if !maps.Equal(clientJobs, jobActions) {
		t.Errorf("jobActions: client has %v, server has %v", clientJobs, jobActions)
	}
	for name := range jobActions {
		if actions[name] == nil {
			t.Errorf("job action %q is not an action", name)
		}
	}
}

func TestStaticFiles(t *testing.T) {
	f := newFixture(t, "")

	code, body, res := f.do("GET", "/", "")
	if code != http.StatusOK || !strings.Contains(body, "<title>app</title>") || res.Header.Get("Cache-Control") != "no-cache" {
		t.Errorf("index: %d cache=%q", code, res.Header.Get("Cache-Control"))
	}
	// Client-side routes get the app shell.
	if code, body, _ := f.do("GET", "/r/my-repo/commit/abc123", ""); code != http.StatusOK || !strings.Contains(body, "<title>app</title>") {
		t.Errorf("client route: %d", code)
	}
	code, _, res = f.do("GET", "/assets/app-1a.js", "")
	if code != http.StatusOK || !strings.Contains(res.Header.Get("Cache-Control"), "immutable") || !strings.Contains(res.Header.Get("Content-Type"), "javascript") {
		t.Errorf("asset: %d %v", code, res.Header)
	}
	if code, _, _ := f.do("GET", "/assets/app-1a.js", "", header("If-None-Match", res.Header.Get("ETag"))); code != http.StatusNotModified {
		t.Errorf("conditional request: %d", code)
	}
	// A missing file is a 404, not the app shell with the wrong content type.
	if code, _, _ := f.do("GET", "/assets/missing.js", ""); code != http.StatusNotFound {
		t.Errorf("missing asset: %d", code)
	}
}

func TestRegistry(t *testing.T) {
	f := newFixture(t, "")
	_ = f
	file := filepath.Join(t.TempDir(), "nested", "state.json")
	state, err := LoadState(file)
	if err != nil {
		t.Fatal(err)
	}
	reg := NewRegistry(state)
	token, err := state.Token()
	if err != nil || len(token) < 32 {
		t.Fatalf("token = %q, %v", token, err)
	}
	first, err := reg.Add(context.Background(), f.repo)
	if err != nil {
		t.Fatal(err)
	}
	if again, _ := reg.Add(context.Background(), f.repo); again != first {
		t.Errorf("adding twice gave %+v then %+v", first, again)
	}

	// Everything survives a restart, readable only by the owner.
	reloadedState, err := LoadState(file)
	if err != nil {
		t.Fatal(err)
	}
	reloaded := NewRegistry(reloadedState)
	if again, _ := reloadedState.Token(); again != token {
		t.Error("token changed across restart")
	}
	if list := reloaded.List(); len(list) != 1 || list[0] != first {
		t.Errorf("reloaded list = %+v", list)
	}
	if fi, err := os.Stat(file); err != nil || fi.Mode().Perm() != 0o600 {
		t.Errorf("state file mode = %v, %v", fi.Mode().Perm(), err)
	}
	if err := reloaded.Remove(first.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := reloaded.Get(context.Background(), first.ID); err == nil {
		t.Error("removed repository still resolves")
	}

	// Removing a repository keeps the token.
	afterRemove, err := LoadState(file)
	if err != nil {
		t.Fatal(err)
	}
	if len(afterRemove.Repos()) != 0 {
		t.Errorf("saved repos after remove = %+v", afterRemove.Repos())
	}
	if again, _ := afterRemove.Token(); again != token {
		t.Error("token lost when the repository list was saved")
	}
}
