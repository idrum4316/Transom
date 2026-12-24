package git

// The fixed sets of values some string fields take. They are part of the
// API: the web client's types list them (see internal/server's TestTypeScript),
// so produce these fields only from these constants, and list any new one
// in its slice.

// Values of FileStatus.Staged and Unstaged, FileChange.Status and
// FileDiff.Status.
const (
	KindModified   = "modified"
	KindAdded      = "added"
	KindDeleted    = "deleted"
	KindRenamed    = "renamed"
	KindCopied     = "copied"
	KindTypeChange = "typechange"
	KindUntracked  = "untracked"
)

// ChangeKinds lists every Kind constant.
var ChangeKinds = []string{KindModified, KindAdded, KindDeleted, KindRenamed, KindCopied, KindTypeChange, KindUntracked}

// Values of Status.State; StateNone when nothing is in progress.
const (
	StateNone       = ""
	StateMerge      = "merge"
	StateRebase     = "rebase"
	StateCherryPick = "cherry-pick"
	StateRevert     = "revert"
	StateBisect     = "bisect"
)

// RepoStates lists every State constant.
var RepoStates = []string{StateNone, StateMerge, StateRebase, StateCherryPick, StateRevert, StateBisect}

// Values of Ref.Type.
const (
	RefHead   = "head"
	RefRemote = "remote"
	RefTag    = "tag"
)

// RefTypes lists every Ref constant.
var RefTypes = []string{RefHead, RefRemote, RefTag}

// Values of GraphView.Scope and Refs.DefaultScope: which branches the
// history graph follows.
const (
	ScopeAll     = "all"
	ScopeLocal   = "local"
	ScopeCurrent = "current"
	// ScopeAuto is the repository's DefaultScope. Requests may ask for it;
	// responses never carry it, so GraphScopes leaves it out.
	ScopeAuto = "auto"
)

// GraphScopes lists every Scope constant a response may carry.
var GraphScopes = []string{ScopeAll, ScopeLocal, ScopeCurrent}

// Values of Comparison.Mode: what the file changes are taken against.
const (
	// CompareMergeBase takes To against where it and From diverged: what To
	// changed since, as a pull request shows it.
	CompareMergeBase = "merge-base"
	// CompareDirect takes To against From as they are.
	CompareDirect = "direct"
	// CompareRange takes To against From's first parent: what the commits
	// from From up to To changed together, both included.
	CompareRange = "range"
)

// CompareModes lists every Compare constant.
var CompareModes = []string{CompareMergeBase, CompareDirect, CompareRange}

// Values of DiffLine.Kind.
const (
	LineContext = "ctx"
	LineAdded   = "add"
	LineDeleted = "del"
)

// DiffLineKinds lists every Line constant.
var DiffLineKinds = []string{LineContext, LineAdded, LineDeleted}

// ErrorCodes lists every value of Error.Code (the Code constants in repo.go).
var ErrorCodes = []string{CodePushRejected, CodeBranchNotMerged}
