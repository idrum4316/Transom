package server

// The JSON API's response types that are not git's own. Every response is
// one of these or a type from internal/git; web/src/api/types.ts is
// generated from them (see TestTypeScript), so a change here shows up in the
// client's type check.

// Meta describes the server and the repositories it knows.
type Meta struct {
	Version string     `json:"version"`
	Repos   []RepoInfo `json:"repos"`
	// DefaultRepo is the id of the repository to open first.
	DefaultRepo string `json:"defaultRepo"`
}

// DirEntry is a directory offered when completing a path.
type DirEntry struct {
	Name string `json:"name"`
	Path string `json:"path"`
	// Repo is set when the directory is a git work tree.
	Repo bool `json:"repo"`
}

// DirListing is the answer to a partially typed directory path.
type DirListing struct {
	// Dir is the directory whose entries are listed.
	Dir string `json:"dir"`
	// DirRepo is set when Dir itself is a git work tree.
	DirRepo bool       `json:"dirRepo"`
	Entries []DirEntry `json:"entries"`
}

// ActionResult is the answer to an action that succeeded.
type ActionResult struct {
	OK bool `json:"ok"`
	// Output is what git printed, for actions whose output is worth showing.
	Output string `json:"output"`
}

// Values of Job.State.
const (
	JobRunning  = "running"
	JobDone     = "done"
	JobFailed   = "failed"
	JobCanceled = "canceled"
)

// JobStates lists every Job constant.
var JobStates = []string{JobRunning, JobDone, JobFailed, JobCanceled}

// Job is a network operation (fetch, pull or push) running in the
// background. Starting one answers with it; it is followed and cancelled
// under /api/repos/{repo}/jobs/{id}.
type Job struct {
	ID     string `json:"id"`
	Action string `json:"action"`
	// State is running until the job is done, failed or canceled.
	State string `json:"state" ts:"JobState"`
	// Version goes up whenever anything else here changes.
	Version int `json:"version"`
	// Progress is the last line of progress git reported, such as
	// "Receiving objects:  45% (450/1000), 1.20 MiB | 2.00 MiB/s".
	Progress string `json:"progress"`
	// Percent is the percentage in Progress, when it has one.
	Percent *int `json:"percent,omitempty"`
	// Output is what git printed, once the job is done.
	Output string `json:"output"`
	// Error says why a failed job failed, as an error response would.
	Error *ErrorResponse `json:"error,omitempty"`
}

// Change is one event of GET /api/repos/{repo}/events. Its hashes are those
// of the repository's Status at the time: a client whose Status carries
// different ones should load it again.
type Change struct {
	RefsHash     string `json:"refsHash"`
	WorktreeHash string `json:"worktreeHash"`
}

// OK answers a request that has nothing else to say.
type OK struct {
	OK bool `json:"ok"`
}

// InGraph answers GET /api/repos/{repo}/commits/{rev}/in-graph, which takes
// the same scope, hide and show parameters as the log.
type InGraph struct {
	// InGraph is set when the commit is in the history those refs reach.
	InGraph bool `json:"inGraph"`
}

// ErrorResponse is the body of every response with an error status.
type ErrorResponse struct {
	// Error explains the failure; for a git failure it is git's own message.
	Error string `json:"error"`
	// Code is set on failures the client may want to handle specially.
	Code string `json:"code,omitempty" ts:"ErrorCode"`
}
