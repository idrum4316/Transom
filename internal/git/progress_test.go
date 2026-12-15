package git

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestProgressWriter(t *testing.T) {
	// What git push --progress and git pull --progress print on stderr,
	// remote padding and all.
	stderr := "Enumerating objects: 5, done.\n" +
		"Counting objects:  50% (2/4)\rCounting objects: 100% (4/4)\rCounting objects: 100% (4/4), done.\n" +
		"Delta compression using up to 4 threads\n" +
		"Writing objects: 100% (3/3), 262 bytes | 262.00 KiB/s, done.\n" +
		"Total 3 (delta 2), reused 0 (delta 0), pack-reused 0 (from 0)\n" +
		"remote: Enumerating objects: 5, done.        \n" +
		"remote: Counting objects:  20% (1/5)        \rremote: Counting objects: 100% (5/5), done.        \n" +
		"remote: Total 3 (delta 2), reused 0 (delta 0), pack-reused 0 (from 0)        \n" +
		"remote: Create a pull request for 'topic':        \n" +
		"To /tmp/origin\n" +
		"   dfa0a6d..0875c23  main -> main\n" +
		"Recevoir des objets:  10% (1/10)\rRecevoir des objets: 100% (10/10), fait.\n" +
		"Énumération des objets: 7, fait.\n" +
		"unterminated"
	want := "remote: Create a pull request for 'topic':\n" +
		"To /tmp/origin\n" +
		"   dfa0a6d..0875c23  main -> main\n" +
		"unterminated\n"

	// However git's writes are split, the result is the same.
	for _, size := range []int{1, 3, 7, len(stderr)} {
		var out bytes.Buffer
		var reports []string
		w := &progressWriter{report: func(line string) { reports = append(reports, line) }, out: &out}
		for s := stderr; s != ""; {
			n := min(size, len(s))
			w.Write([]byte(s[:n]))
			s = s[n:]
		}
		w.Close()
		if out.String() != want {
			t.Errorf("chunks of %d: kept\n%s\nwant\n%s", size, out.String(), want)
		}
		if len(reports) != 18 || reports[1] != "Counting objects:  50% (2/4)" || reports[7] != "remote: Enumerating objects: 5, done." {
			t.Errorf("chunks of %d: reports = %q", size, reports)
		}
	}
}

func TestProgressWriterInterruptedMeter(t *testing.T) {
	// A transfer that dies mid-meter: the error follows the last frame's
	// carriage return, and must not be taken for the meter's last frame.
	for _, tc := range []struct{ stderr, want string }{
		{
			"Receiving objects:  45% (450/1000), 1.2 MiB | 2 MiB/s\rReceiving objects:  46% (460/1000)\rfatal: early EOF\nfatal: fetch-pack: invalid index-pack output\n",
			"fatal: early EOF\nfatal: fetch-pack: invalid index-pack output\n",
		},
		{
			"Writing objects:  10% (1/10)\rfatal: the remote end hung up unexpectedly\n",
			"fatal: the remote end hung up unexpectedly\n",
		},
		{
			// Without a line end when the stream ends.
			"Counting objects:  50% (2/4)\rerror: cut short",
			"error: cut short\n",
		},
		{
			// An unfinished frame left when the stream ends is still progress.
			"Counting objects:  50% (2/4)\rCounting objects: 100% (4/4), done.",
			"",
		},
	} {
		for _, size := range []int{1, 5, len(tc.stderr)} {
			var out bytes.Buffer
			w := &progressWriter{report: func(string) {}, out: &out}
			for s := tc.stderr; s != ""; {
				n := min(size, len(s))
				w.Write([]byte(s[:n]))
				s = s[n:]
			}
			w.Close()
			if out.String() != tc.want {
				t.Errorf("%q in chunks of %d: kept %q, want %q", tc.stderr, size, out.String(), tc.want)
			}
		}
	}
}

func TestProgressPercent(t *testing.T) {
	for line, want := range map[string]int{
		"Receiving objects:  45% (450/1000), 1.20 MiB | 2.00 MiB/s": 45,
		"remote: Counting objects: 100% (5/5), done.":               100,
		"Enumerating objects: 5, done.":                             -1,
		"Moved 50% of the way":                                      -1,
	} {
		got, ok := ProgressPercent(line)
		if !ok {
			got = -1
		}
		if got != want {
			t.Errorf("ProgressPercent(%q) = %d, want %d", line, got, want)
		}
	}
}

func TestFetchProgress(t *testing.T) {
	r := newTestRepo(t)
	origin := t.TempDir()
	r.gitIn(origin, "init", "-q", "-b", "main")
	for i := range 50 {
		if err := os.WriteFile(filepath.Join(origin, "f"+strconv.Itoa(i)), bytes.Repeat([]byte{byte(i)}, 4096), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	r.gitIn(origin, "add", "-A")
	r.gitIn(origin, "commit", "-q", "-m", "files")
	r.git("remote", "add", "origin", origin)

	var reports []string
	out, err := r.Fetch(WithProgress(ctx, func(line string) { reports = append(reports, line) }))
	if err != nil {
		t.Fatal(err)
	}
	if len(reports) == 0 {
		t.Error("no progress reported")
	}
	if strings.Contains(out, "objects") {
		t.Errorf("progress left in the output: %q", out)
	}
	if !strings.Contains(out, "origin/main") {
		t.Errorf("output = %q, want the updated ref", out)
	}
}

// hangingRemote adds a remote whose ssh never answers, and returns the file
// the fake ssh writes its pid to.
func hangingRemote(t *testing.T, r *testRepo) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("needs a shell script as ssh")
	}
	dir := t.TempDir()
	pidFile := filepath.Join(dir, "pid")
	ssh := filepath.Join(dir, "ssh")
	script := "#!/bin/sh\necho $$ > '" + pidFile + "'\nexec sleep 60\n"
	if err := os.WriteFile(ssh, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_SSH_COMMAND", ssh)
	r.git("remote", "add", "origin", "ssh://git.invalid/repo.git")
	return pidFile
}

// alive reports whether pid is a process that has not exited.
func alive(pid string) bool {
	stat, err := os.ReadFile("/proc/" + pid + "/stat")
	if err != nil {
		return false
	}
	// The state follows the parenthesised command name; Z is a zombie.
	_, rest, _ := strings.Cut(string(stat), ") ")
	return !strings.HasPrefix(rest, "Z")
}

func TestCancelFetch(t *testing.T) {
	r := newTestRepo(t)
	pidFile := hangingRemote(t, r)

	cctx, cancel := context.WithCancel(ctx)
	done := make(chan error, 1)
	go func() {
		_, err := r.Fetch(cctx)
		done <- err
	}()

	var pid string
	for deadline := time.Now().Add(10 * time.Second); pid == ""; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the fake ssh never started")
		}
		b, _ := os.ReadFile(pidFile)
		pid = strings.TrimSpace(string(b))
	}

	// Another write waits its turn, and gives up when cancelled.
	wctx, wcancel := context.WithTimeout(ctx, 100*time.Millisecond)
	defer wcancel()
	if _, err := r.CreateTag(wctx, "v1", ""); !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("write queued behind the fetch: err = %v, want a deadline error", err)
	}

	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Errorf("cancelled fetch: err = %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("cancelling did not stop the fetch")
	}
	if _, err := os.Stat("/proc/self/stat"); err == nil {
		for deadline := time.Now().Add(3 * time.Second); alive(pid); time.Sleep(20 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatal("ssh outlived the cancelled fetch")
			}
		}
	}
}
