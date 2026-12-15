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

// OK answers a request that has nothing else to say.
type OK struct {
	OK bool `json:"ok"`
}

// ErrorResponse is the body of every response with an error status.
type ErrorResponse struct {
	// Error explains the failure; for a git failure it is git's own message.
	Error string `json:"error"`
	// Code is set on failures the client may want to handle specially.
	Code string `json:"code,omitempty" ts:"ErrorCode"`
}
