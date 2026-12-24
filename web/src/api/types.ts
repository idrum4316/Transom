// Code generated from the Go types in internal/git and internal/server. DO NOT EDIT.
// Regenerate with "make types" after changing them.

/** How a file changed. */
export type ChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'untracked'

/** An operation in progress; empty when there is none. */
export type RepoState = '' | 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect'

/** A local branch (head), remote-tracking branch or tag. */
export type RefType = 'head' | 'remote' | 'tag'

/** Which branches the history graph follows. */
export type GraphScope = 'all' | 'local' | 'current'

/** What a comparison takes its file changes against: where the two diverged, the one itself, or its parent. */
export type CompareMode = 'merge-base' | 'direct' | 'range'

/** Context, added or deleted. */
export type DiffLineKind = 'ctx' | 'add' | 'del'

/** Failures the client may handle specially; see ErrorResponse.code. */
export type ErrorCode = 'push-rejected' | 'branch-not-merged'

/** Where a job is: running, or how it ended. */
export type JobState = 'running' | 'done' | 'failed' | 'canceled'

/** RepoInfo identifies a repository the server knows about. */
export interface RepoInfo {
  id: string
  name: string
  path: string
}

/** Meta describes the server and the repositories it knows. */
export interface Meta {
  version: string
  repos: RepoInfo[]
  /** DefaultRepo is the id of the repository to open first. */
  defaultRepo: string
}

/** DirEntry is a directory offered when completing a path. */
export interface DirEntry {
  name: string
  path: string
  /** Repo is set when the directory is a git work tree. */
  repo: boolean
}

/** DirListing is the answer to a partially typed directory path. */
export interface DirListing {
  /** Dir is the directory whose entries are listed. */
  dir: string
  /** DirRepo is set when Dir itself is a git work tree. */
  dirRepo: boolean
  entries: DirEntry[]
}

/** OK answers a request that has nothing else to say. */
export interface OK {
  ok: boolean
}

/**
 * SubmoduleStatus says how a submodule's work tree differs from what the
 * index records for it.
 */
export interface SubmoduleStatus {
  /**
   * Commit is set when another commit is checked out in it than the one
   * recorded.
   */
  commit?: boolean
  /** Modified is set when its tracked files have changes. */
  modified?: boolean
  /** Untracked is set when it has untracked files. */
  untracked?: boolean
}

/**
 * FileStatus describes one changed path in the working copy. A path can be
 * both staged and unstaged when the index and the work tree each differ.
 */
export interface FileStatus {
  path: string
  origPath?: string
  /** Staged is the change recorded in the index relative to HEAD. */
  staged?: ChangeKind
  /** Unstaged is the change in the work tree relative to the index. */
  unstaged?: ChangeKind
  conflict?: boolean
  /**
   * Submodule is set when the path is a submodule, and says what has
   * changed in its work tree.
   */
  submodule?: SubmoduleStatus
  /**
   * Nested is set on an untracked directory that holds a repository of
   * its own without being a submodule.
   */
  nested?: boolean
}

/** Status is the state of the working copy. */
export interface Status {
  branch: string
  head: string
  detached: boolean
  upstream: string
  ahead: number
  behind: number
  /**
   * State names an operation that is in progress: merge, rebase,
   * cherry-pick, revert or bisect.
   */
  state: RepoState
  files: FileStatus[]
  truncated?: boolean
  /** LastFetch is when FETCH_HEAD was last written, in unix seconds. */
  lastFetch: number
  /**
   * RefsHash changes whenever any ref or HEAD moves; the browser uses it
   * to know when history needs reloading.
   */
  refsHash: string
  /**
   * WorktreeHash changes whenever anything else here does, and whenever a
   * changed file or the index is written to; the browser uses it to know
   * when status and working-copy diffs need reloading.
   */
  worktreeHash: string
}

/** Branch is a local branch. */
export interface Branch {
  name: string
  hash: string
  upstream?: string
  ahead: number
  behind: number
  /** Gone is set when the configured upstream no longer exists. */
  gone?: boolean
  current?: boolean
  /** Merged is set when the branch is fully contained in the default branch. */
  merged?: boolean
  date: number
  subject: string
}

/** RemoteBranch is a remote-tracking branch such as origin/main. */
export interface RemoteBranch {
  /** Name is the short ref name including the remote, e.g. "origin/main". */
  name: string
  /** Branch is the name on the remote, e.g. "main". */
  branch: string
  hash: string
  date: number
  subject: string
}

/** Remote is a configured remote and its tracking branches. */
export interface Remote {
  name: string
  /**
   * URL is the fetch URL in display form: no scheme and no credentials.
   * It is empty for a remote that is no longer configured but has left
   * tracking branches behind.
   */
  url: string
  /**
   * ConfigURL is the fetch URL as configured, to edit or copy, but for any
   * credentials in it.
   */
  configUrl: string
  /** HasCredentials is set when credentials were left out of ConfigURL. */
  hasCredentials?: boolean
  /**
   * PushURL is the URL pushes go to, in display form, when one is
   * configured separately.
   */
  pushUrl?: string
  branches: RemoteBranch[]
}

/** Tag is a tag; Hash is the commit it resolves to. */
export interface Tag {
  name: string
  hash: string
  date: number
  subject: string
}

/** Stash is one entry of the stash list. */
export interface Stash {
  index: number
  ref: string
  hash: string
  message: string
  date: number
}

/** Refs lists everything the sidebar shows. */
export interface Refs {
  /** Head is the commit HEAD points at, empty in a fresh repository. */
  head: string
  /** DefaultBranch is the trunk: the remote's default branch when known. */
  defaultBranch: string
  /**
   * DefaultScope is the scope the history graph follows until the user
   * picks one: every branch in a small repository, local ones in a big one.
   */
  defaultScope: GraphScope
  branches: Branch[]
  remotes: Remote[]
  tags: Tag[]
  stashes: Stash[]
}

/** Ref is a decoration on a commit. */
export interface Ref {
  name: string
  /** Type is "head" (local branch), "remote" or "tag". */
  type: RefType
  /** Current marks the branch HEAD is attached to. */
  current?: boolean
}

/** Commit is one row of history. */
export interface Commit {
  hash: string
  parents: string[]
  author: string
  email: string
  /** Date is the author date in unix seconds. */
  date: number
  subject: string
  refs?: Ref[]
  /** Head is set on the commit HEAD points at. */
  head?: boolean
}

/** FileChange is one file touched by a commit or a comparison. */
export interface FileChange {
  path: string
  oldPath?: string
  status: ChangeKind
  additions: number
  deletions: number
  binary?: boolean
  /**
   * Submodule is set when the path is a submodule, which has no lines to
   * count: git counts its commit as one line removed and one added.
   */
  submodule?: boolean
}

/** CommitDetail is everything the commit panel shows. */
export interface CommitDetail extends Commit {
  body: string
  committer: string
  committerEmail: string
  commitDate: number
  files: FileChange[]
  additions: number
  deletions: number
}

/**
 * InGraph answers GET /api/repos/{repo}/commits/{rev}/in-graph, which takes
 * the same scope, hide and show parameters as the log.
 */
export interface InGraph {
  /** InGraph is set when the commit is in the history those refs reach. */
  inGraph: boolean
}

/**
 * Comparison is what differs between two revisions: From, the older or
 * receiving side, and To. Files is the difference between the trees of Base
 * and To.
 */
export interface Comparison {
  /** From and To are the commits the two revisions resolved to. */
  from: string
  to: string
  /**
   * Mode is how they were compared. It is direct when what was asked for
   * is not possible: from a merge base there is none of, or a range that
   * does not lead from From to To.
   */
  mode: CompareMode
  /**
   * Base is the old side of the file changes: a commit, or the empty tree
   * when a range starts at a root commit.
   */
  base: string
  /**
   * Ahead counts the commits in To's history that are not in From's. In a
   * range, From's own commit counts too.
   */
  ahead: number
  /** Behind counts the commits in From's history that are not in To's. */
  behind: number
  /**
   * AheadCommits and BehindCommits list those commits, newest first, up
   * to a few hundred of each.
   */
  aheadCommits: Commit[]
  behindCommits: Commit[]
  files: FileChange[]
  additions: number
  deletions: number
}

/** DiffLine is one line of a hunk. Kind is "ctx", "add" or "del". */
export interface DiffLine {
  kind: DiffLineKind
  old?: number
  new?: number
  text: string
  noEol?: boolean
}

/** DiffHunk is a contiguous block of changes with its context. */
export interface DiffHunk {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  section?: string
  lines: DiffLine[]
}

/**
 * SubmoduleCommit is one of the commits between the two sides of a
 * SubmoduleDiff.
 */
export interface SubmoduleCommit {
  hash: string
  author: string
  date: number
  subject: string
  /** Removed marks a commit Old has and New lacks. */
  removed?: boolean
}

/**
 * SubmoduleDiff is how a submodule changed: the commit recorded for it on
 * each side, and the commits between the two.
 */
export interface SubmoduleDiff {
  /**
   * Old and New are the commits on each side. Old is empty when the
   * submodule was added, and New when it was removed.
   */
  old?: string
  new?: string
  /**
   * Added counts the commits New has and Old lacks, and Removed those Old
   * has and New lacks: a submodule moved back has only removed ones.
   */
  added: number
  removed: number
  /** Commits lists the first 50 of them, newest first. */
  commits: SubmoduleCommit[]
  /**
   * Missing is set when the commits between Old and New cannot be listed,
   * because the submodule is not checked out here or lacks one of them.
   */
  missing?: boolean
  /**
   * Modified and Untracked are set, in a diff of the work tree, when the
   * submodule's own files have changes, or it has untracked files. Those
   * belong to the submodule: they are committed there, not here.
   */
  modified?: boolean
  untracked?: boolean
}

/** FileDiff is the parsed diff of a single file. */
export interface FileDiff {
  path: string
  oldPath?: string
  status: ChangeKind
  binary?: boolean
  additions: number
  deletions: number
  hunks: DiffHunk[]
  truncated?: boolean
  /**
   * NewTotal is the number of lines in the new version of the file, or 0
   * when unknown. It lets the viewer say how many lines follow the last
   * hunk.
   */
  newTotal?: number
  /**
   * Version names the two contents compared, by git's object ids. A
   * request to stage or unstage some of this diff's lines quotes it, and
   * is refused if the file has changed since. Empty when only the file's
   * name or mode changed.
   */
  version?: string
  /**
   * Submodule is set when the path is a submodule, which has no lines to
   * show: it is what changed in their place.
   */
  submodule?: SubmoduleDiff
  /**
   * Nested is set on an untracked directory that holds a repository of
   * its own, which has no diff.
   */
  nested?: boolean
}

/**
 * Submodule is a path for which the index records a commit, and the state
 * of what is checked out there.
 */
export interface Submodule {
  path: string
  /**
   * Name and URL are its entry in .gitmodules, found by its path. Both
   * are empty when it has none.
   */
  name?: string
  url?: string
  /**
   * Registered is set when .gitmodules has an entry for it. Without one
   * it is a repository someone ran git add on: its commit is recorded,
   * but nobody else can fetch it.
   */
  registered: boolean
  /**
   * Recorded is the commit the index records for it; empty while it is
   * conflicted.
   */
  recorded: string
  /**
   * Head is the commit checked out in it; empty when it is not checked
   * out, as in a fresh clone.
   */
  head?: string
  /** Conflict is set when a merge left it unmerged. */
  conflict?: boolean
  /**
   * Modified is set when its tracked files have changes, and Untracked
   * when it has untracked files.
   */
  modified?: boolean
  untracked?: boolean
}

/**
 * Change is one event of GET /api/repos/{repo}/events. Its hashes are those
 * of the repository's Status at the time: a client whose Status carries
 * different ones should load it again.
 */
export interface Change {
  refsHash: string
  worktreeHash: string
}

/** ActionResult is the answer to an action that succeeded. */
export interface ActionResult {
  ok: boolean
  /** Output is what git printed, for actions whose output is worth showing. */
  output: string
}

/** ErrorResponse is the body of every response with an error status. */
export interface ErrorResponse {
  /** Error explains the failure; for a git failure it is git's own message. */
  error: string
  /** Code is set on failures the client may want to handle specially. */
  code?: ErrorCode
}

/**
 * Job is a network operation (fetch, pull or push) running in the
 * background. Starting one answers with it; it is followed and cancelled
 * under /api/repos/{repo}/jobs/{id}.
 */
export interface Job {
  id: string
  action: string
  /** State is running until the job is done, failed or canceled. */
  state: JobState
  /** Version goes up whenever anything else here changes. */
  version: number
  /**
   * Progress is the last line of progress git reported, such as
   * "Receiving objects:  45% (450/1000), 1.20 MiB | 2.00 MiB/s".
   */
  progress: string
  /** Percent is the percentage in Progress, when it has one. */
  percent?: number
  /** Output is what git printed, once the job is done. */
  output: string
  /** Error says why a failed job failed, as an error response would. */
  error?: ErrorResponse
}
