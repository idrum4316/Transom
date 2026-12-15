package server

import (
	"encoding/json"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"transom/internal/git"
)

func (f *fixture) git(dir string, args ...string) {
	f.t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		f.t.Fatalf("git %v: %v\n%s", args, err, out)
	}
}

// job decodes a response that should be a job.
func (f *fixture) job(code int, body string, want int) Job {
	f.t.Helper()
	if code != want {
		f.t.Fatalf("status %d, want %d: %s", code, want, body)
	}
	var j Job
	if err := json.Unmarshal([]byte(body), &j); err != nil || j.ID == "" {
		f.t.Fatalf("not a job: %v in %s", err, body)
	}
	return j
}

// follow waits for a job to finish, as the browser does.
func (f *fixture) follow(j Job) Job {
	f.t.Helper()
	deadline := time.Now().Add(30 * time.Second)
	for j.State == JobRunning {
		if time.Now().After(deadline) {
			f.t.Fatalf("job still running: %+v", j)
		}
		code, body, _ := f.do("GET", "/api/repos/"+f.id+"/jobs/"+j.ID+"?since="+strconv.Itoa(j.Version), "")
		j = f.job(code, body, http.StatusOK)
	}
	return j
}

func TestJobs(t *testing.T) {
	f := newFixture(t, "")
	base := "/api/repos/" + f.id
	origin := t.TempDir()
	f.git(origin, "init", "-q", "--bare", "-b", "main")
	f.git(f.repo, "remote", "add", "origin", origin)

	// Network actions answer at once with a job, which runs to the end.
	code, body, _ := f.do("POST", base+"/push", `{}`)
	push := f.follow(f.job(code, body, http.StatusAccepted))
	if push.Action != "push" || push.State != JobDone || push.Error != nil || !strings.Contains(push.Output, "main -> main") {
		t.Errorf("push = %+v", push)
	}
	if strings.Contains(push.Output, "objects") {
		t.Errorf("progress left in the output: %q", push.Output)
	}

	// A failure carries the error response the action would have had.
	other := t.TempDir()
	f.git(other, "clone", "-q", origin, ".")
	f.git(other, "commit", "-q", "--allow-empty", "-m", "theirs")
	f.git(other, "push", "-q", "origin", "main")
	f.git(f.repo, "commit", "-q", "--allow-empty", "-m", "ours")
	code, body, _ = f.do("POST", base+"/push", ``)
	rejected := f.follow(f.job(code, body, http.StatusAccepted))
	if rejected.State != JobFailed || rejected.Error == nil || rejected.Error.Code != git.CodePushRejected {
		t.Errorf("rejected push = %+v", rejected)
	}

	// Bad input is still refused before anything starts.
	if code, body, _ := f.do("POST", base+"/pull", `{"mode":"rebase","force":true}`); code != http.StatusBadRequest {
		t.Errorf("pull with an unknown field: %d %s", code, body)
	}

	// Finished jobs can still be listed and read.
	var list []Job
	code, body, _ = f.do("GET", base+"/jobs", "")
	if err := json.Unmarshal([]byte(body), &list); code != http.StatusOK || err != nil || len(list) != 2 || list[0].ID != push.ID || list[1].ID != rejected.ID {
		t.Errorf("jobs: %d %s", code, body)
	}
	code, body, _ = f.do("GET", base+"/jobs/"+push.ID, "")
	if again := f.job(code, body, http.StatusOK); again.State != JobDone || again.Version != push.Version {
		t.Errorf("job read again = %+v, was %+v", again, push)
	}
	if code, _, _ := f.do("GET", base+"/jobs/nope", ""); code != http.StatusNotFound {
		t.Errorf("unknown job: %d", code)
	}
	if code, _, _ := f.do("GET", "/api/repos/other/jobs/"+push.ID, ""); code != http.StatusNotFound {
		t.Errorf("job through another repository: %d", code)
	}
	if code, _, _ := f.do("GET", "/api/repos/other/jobs", ""); code != http.StatusNotFound {
		t.Errorf("jobs of an unknown repository: %d", code)
	}
	if code, _, _ := f.do("GET", base+"/jobs/"+push.ID+"?since=x", ""); code != http.StatusBadRequest {
		t.Errorf("bad since: %d", code)
	}
}

func TestCancelJob(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("needs a shell script as ssh")
	}
	f := newFixture(t, "")
	base := "/api/repos/" + f.id

	// A remote whose ssh never answers.
	dir := t.TempDir()
	started := filepath.Join(dir, "started")
	ssh := filepath.Join(dir, "ssh")
	if err := os.WriteFile(ssh, []byte("#!/bin/sh\ntouch '"+started+"'\nexec sleep 60\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GIT_SSH_COMMAND", ssh)
	f.git(f.repo, "remote", "add", "origin", "ssh://git.invalid/repo.git")

	code, body, _ := f.do("POST", base+"/fetch", ``)
	j := f.job(code, body, http.StatusAccepted)
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		if _, err := os.Stat(started); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the fake ssh never started")
		}
	}
	code, body, _ = f.do("GET", base+"/jobs/"+j.ID, "")
	if running := f.job(code, body, http.StatusOK); running.State != JobRunning {
		t.Fatalf("hung fetch = %+v", running)
	}

	start := time.Now()
	code, body, _ = f.do("DELETE", base+"/jobs/"+j.ID, "")
	if j = f.job(code, body, http.StatusOK); j.State != JobCanceled || j.Error != nil {
		t.Errorf("cancelled fetch = %+v", j)
	}
	if took := time.Since(start); took > cancelWait/2 {
		t.Errorf("cancelling took %v", took)
	}

	// The repository is free for the next write.
	if code, body, _ := f.do("POST", base+"/tag", `{"name":"after-cancel"}`); code != http.StatusOK {
		t.Errorf("tag after cancel: %d %s", code, body)
	}
}
