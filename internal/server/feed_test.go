package server

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"transom/internal/git"
)

// next waits for the next change on ch.
func next(t *testing.T, ch <-chan Change) Change {
	t.Helper()
	select {
	case c := <-ch:
		return c
	case <-time.After(10 * time.Second):
		t.Fatal("no change announced")
	}
	return Change{}
}

func TestFeed(t *testing.T) {
	f := newFixture(t, "")
	repo, err := git.Open(context.Background(), f.repo)
	if err != nil {
		t.Fatal(err)
	}
	fd := newFeed()
	fd.interval = 20 * time.Millisecond

	a, stopA := fd.subscribe(repo)
	first := next(t, a)
	if first.RefsHash == "" || first.WorktreeHash == "" {
		t.Fatalf("first change = %+v", first)
	}

	// A second tab shares the watcher and hears the current hashes at once.
	b, stopB := fd.subscribe(repo)
	if got := next(t, b); got != first {
		t.Errorf("second subscriber got %+v, want %+v", got, first)
	}
	if n := len(fd.watchers); n != 1 {
		t.Errorf("%d watchers for one repository", n)
	}

	file := filepath.Join(f.repo, "a.txt")
	write := func(data string, mtime time.Time) {
		t.Helper()
		if err := os.WriteFile(file, []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(file, mtime, mtime); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Now()
	write("two\n", now.Add(time.Second))
	edited := next(t, a)
	if edited.WorktreeHash == first.WorktreeHash || edited.RefsHash != first.RefsHash {
		t.Errorf("after an edit: %+v, before %+v", edited, first)
	}
	// Editing a file that is already modified leaves git status as it was,
	// but not the hash.
	write("six\n", now.Add(2*time.Second))
	if again := next(t, a); again.WorktreeHash == edited.WorktreeHash {
		t.Error("a second edit to a modified file went unnoticed")
	}

	f.git(f.repo, "commit", "-qam", "second")
	if c := next(t, a); c.RefsHash == first.RefsHash {
		t.Error("a commit did not change refsHash")
	}

	stopA()
	stopB()
	stopB()
	if n := len(fd.watchers); n != 0 {
		t.Errorf("%d watchers left with nobody following", n)
	}
}

func TestEventsEndpoint(t *testing.T) {
	f := newFixture(t, testToken)
	// With an interval far longer than next waits, every change after the
	// first can only arrive because something poked the watcher.
	f.s.feed.interval = time.Hour
	origin := t.TempDir()
	f.git(origin, "init", "-q", "--bare", "-b", "main")
	f.git(f.repo, "remote", "add", "origin", origin)
	other := t.TempDir()
	f.git(other, "clone", "-q", origin, ".")
	f.git(other, "commit", "-q", "--allow-empty", "-m", "theirs")
	f.git(other, "push", "-q", "origin", "main")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", f.srv.URL+"/api/repos/"+f.id+"/events", nil)
	bearer(req)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK || !strings.HasPrefix(res.Header.Get("Content-Type"), "text/event-stream") {
		t.Fatalf("events: %d %s", res.StatusCode, res.Header.Get("Content-Type"))
	}

	events := make(chan Change)
	go func() {
		sc := bufio.NewScanner(res.Body)
		for sc.Scan() {
			if data, ok := strings.CutPrefix(sc.Text(), "data: "); ok {
				var c Change
				if json.Unmarshal([]byte(data), &c) == nil {
					select {
					case events <- c:
					case <-ctx.Done():
						return
					}
				}
			}
		}
		close(events)
	}()
	first := next(t, events)

	if err := os.WriteFile(filepath.Join(f.repo, "new.txt"), []byte("x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	// An action pokes the watcher.
	if code, body, _ := f.do("POST", "/api/repos/"+f.id+"/stage", `{"all":true}`, bearer); code != http.StatusOK {
		t.Fatalf("stage: %d %s", code, body)
	}
	staged := next(t, events)
	if staged.WorktreeHash == first.WorktreeHash {
		t.Errorf("staging did not change worktreeHash: %+v", staged)
	}

	// So does a job when it finishes.
	code, body, _ := f.do("POST", "/api/repos/"+f.id+"/fetch", `{}`, bearer)
	f.job(code, body, http.StatusAccepted)
	if c := next(t, events); c.RefsHash == staged.RefsHash {
		t.Errorf("fetching did not change refsHash: %+v", c)
	}

	if code, _, _ := f.do("GET", "/api/repos/nope/events", "", bearer); code != http.StatusNotFound {
		t.Errorf("unknown repository: %d", code)
	}
}
