package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"log"
	"net/http"
	"slices"
	"strconv"
	"sync"
	"time"

	"transom/internal/git"
)

// Network operations run as jobs: the request that starts one is answered
// at once, and the job runs on until git is done, it is cancelled, or
// jobTimeout passes. The browser follows it with GET …/jobs/{id}, which
// reports git's progress, and cancels it with DELETE …/jobs/{id}.
//
// Jobs live in memory only. A finished job is kept for jobRetention, long
// enough for a browser that was polling it to read the result.

const (
	// jobTimeout bounds a job nobody cancels. It is generous because the
	// user can cancel a job that is taking too long.
	jobTimeout = time.Hour
	// jobRetention is how long a finished job can still be read.
	jobRetention = 5 * time.Minute
	// maxJobWait bounds how long GET …/jobs/{id}?since= waits for news.
	maxJobWait = 25 * time.Second
	// cancelWait is how long DELETE waits for git to exit before answering
	// with a job that is still running.
	cancelWait = 5 * time.Second
)

// job is a Job and what it takes to run it. Its exported state is guarded
// by jobStore.mu.
type job struct {
	Job
	repo string
	// seq orders jobs by when they started.
	seq    int
	cancel context.CancelFunc
	// changed is closed, and replaced, whenever Job changes.
	changed chan struct{}
	// done is closed when the job has finished.
	done chan struct{}
}

type jobStore struct {
	mu   sync.Mutex
	byID map[string]*job
	seq  int
	// retention is how long finished jobs are kept; tests shorten it.
	retention time.Duration
	// after, when set, is called with the repository once a job has run.
	after func(*git.Repo)
}

func newJobStore() *jobStore {
	return &jobStore{byID: map[string]*job{}, retention: jobRetention}
}

func newJobID() string {
	var b [8]byte
	rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

// start runs op on repo in the background and returns the new job.
func (s *jobStore) start(repoID, action string, repo *git.Repo, op operation) Job {
	ctx, cancel := context.WithTimeout(context.Background(), jobTimeout)
	j := &job{
		Job:     Job{ID: newJobID(), Action: action, State: JobRunning},
		repo:    repoID,
		cancel:  cancel,
		changed: make(chan struct{}),
		done:    make(chan struct{}),
	}
	s.mu.Lock()
	s.seq++
	j.seq = s.seq
	s.byID[j.ID] = j
	snapshot := j.Job
	s.mu.Unlock()

	ctx = git.WithProgress(ctx, func(line string) {
		s.update(j, func(v *Job) {
			v.Progress = line
			v.Percent = nil
			if p, ok := git.ProgressPercent(line); ok {
				v.Percent = &p
			}
		})
	})
	go func() {
		defer cancel()
		out, err := op(ctx, repo)
		if s.after != nil {
			s.after(repo)
		}
		s.update(j, func(v *Job) {
			switch {
			case err == nil:
				v.State, v.Output = JobDone, out
			case errors.Is(err, context.Canceled):
				v.State = JobCanceled
			default:
				status, resp := errorResponse(err)
				if status == http.StatusInternalServerError {
					log.Printf("%s job in %s: %v", action, repoID, err)
				}
				v.State, v.Error = JobFailed, &resp
			}
		})
		close(j.done)
		time.AfterFunc(s.retention, func() {
			s.mu.Lock()
			delete(s.byID, j.ID)
			s.mu.Unlock()
		})
	}()
	return snapshot
}

// update changes a job's state and wakes everyone waiting for news of it.
func (s *jobStore) update(j *job, fn func(*Job)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	fn(&j.Job)
	j.Version++
	close(j.changed)
	j.changed = make(chan struct{})
}

// get finds a job of the given repository.
func (s *jobStore) get(repoID, id string) (*job, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	j, ok := s.byID[id]
	if !ok || j.repo != repoID {
		return nil, errJobNotFound
	}
	return j, nil
}

// snapshot returns the job's current state, and a channel closed when it
// next changes.
func (s *jobStore) snapshot(j *job) (Job, <-chan struct{}) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return j.Job, j.changed
}

// list returns the jobs of a repository, oldest first.
func (s *jobStore) list(repoID string) []Job {
	s.mu.Lock()
	defer s.mu.Unlock()
	var found []*job
	for _, j := range s.byID {
		if j.repo == repoID {
			found = append(found, j)
		}
	}
	slices.SortFunc(found, func(a, b *job) int { return a.seq - b.seq })
	out := make([]Job, len(found))
	for i, j := range found {
		out[i] = j.Job
	}
	return out
}

var errJobNotFound = errors.New("job not found")

func (s *server) handleJobs(w http.ResponseWriter, r *http.Request) {
	repoID := r.PathValue("repo")
	if _, err := s.opts.Registry.Get(r.Context(), repoID); err != nil {
		s.error(w, r, err)
		return
	}
	s.json(w, r, http.StatusOK, s.jobs.list(repoID))
}

// handleJob reports a job. With ?since=N it waits, for a while, until the
// job's version is past N, so a client can follow a job without polling.
func (s *server) handleJob(w http.ResponseWriter, r *http.Request) {
	j, err := s.jobs.get(r.PathValue("repo"), r.PathValue("id"))
	if err != nil {
		s.error(w, r, err)
		return
	}
	v, changed := s.jobs.snapshot(j)
	if since := r.URL.Query().Get("since"); since != "" {
		n, err := strconv.Atoi(since)
		if err != nil {
			s.fail(w, r, http.StatusBadRequest, "since must be a number")
			return
		}
		timeout := time.NewTimer(maxJobWait)
		defer timeout.Stop()
		for v.Version <= n && v.State == JobRunning {
			select {
			case <-changed:
			case <-timeout.C:
				s.json(w, r, http.StatusOK, v)
				return
			case <-r.Context().Done():
				return
			}
			v, changed = s.jobs.snapshot(j)
		}
	}
	s.json(w, r, http.StatusOK, v)
}

// handleCancelJob stops a running job and answers with its state once git
// has exited, or after cancelWait if it is slow to. Cancelling a finished
// job changes nothing.
func (s *server) handleCancelJob(w http.ResponseWriter, r *http.Request) {
	j, err := s.jobs.get(r.PathValue("repo"), r.PathValue("id"))
	if err != nil {
		s.error(w, r, err)
		return
	}
	j.cancel()
	select {
	case <-j.done:
	case <-time.After(cancelWait):
	case <-r.Context().Done():
		return
	}
	v, _ := s.jobs.snapshot(j)
	s.json(w, r, http.StatusOK, v)
}
