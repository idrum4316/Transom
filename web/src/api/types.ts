// Shapes of the JSON API served by the Go backend (internal/git, internal/server).

export interface RepoInfo {
  id: string
  name: string
  path: string
}

export interface Meta {
  version: string
  repos: RepoInfo[]
  defaultRepo: string
}

export type ChangeKind = 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'typechange' | 'untracked'

export interface FileStatus {
  path: string
  origPath?: string
  /** Change recorded in the index, relative to HEAD. */
  staged?: ChangeKind
  /** Change in the work tree, relative to the index. */
  unstaged?: ChangeKind
  conflict?: boolean
}

export type RepoState = '' | 'merge' | 'rebase' | 'cherry-pick' | 'revert' | 'bisect'

export interface Status {
  branch: string
  head: string
  detached: boolean
  upstream: string
  ahead: number
  behind: number
  state: RepoState
  files: FileStatus[]
  truncated?: boolean
  lastFetch: number
  refsHash: string
}

export interface Branch {
  name: string
  hash: string
  upstream?: string
  ahead: number
  behind: number
  gone?: boolean
  current?: boolean
  merged?: boolean
  date: number
  subject: string
}

export interface RemoteBranch {
  name: string
  branch: string
  hash: string
  date: number
  subject: string
}

export interface Remote {
  name: string
  url: string
  branches: RemoteBranch[]
}

export interface Tag {
  name: string
  hash: string
  date: number
  subject: string
}

export interface Stash {
  index: number
  ref: string
  hash: string
  message: string
  date: number
}

export interface Refs {
  head: string
  defaultBranch: string
  branches: Branch[]
  remotes: Remote[]
  tags: Tag[]
  stashes: Stash[]
}

export interface Ref {
  name: string
  type: 'head' | 'remote' | 'tag'
  current?: boolean
}

export interface Commit {
  hash: string
  parents: string[]
  author: string
  email: string
  date: number
  subject: string
  refs?: Ref[]
  head?: boolean
}

export interface FileChange {
  path: string
  oldPath?: string
  status: ChangeKind
  additions: number
  deletions: number
  binary?: boolean
}

export interface CommitDetail extends Commit {
  body: string
  committer: string
  committerEmail: string
  commitDate: number
  files: FileChange[]
  additions: number
  deletions: number
}

export interface DiffLine {
  kind: 'ctx' | 'add' | 'del'
  old?: number
  new?: number
  text: string
  noEol?: boolean
}

export interface DiffHunk {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  section?: string
  lines: DiffLine[]
}

export interface FileDiff {
  path: string
  oldPath?: string
  status: ChangeKind
  binary?: boolean
  additions: number
  deletions: number
  hunks: DiffHunk[]
  truncated?: boolean
  newTotal?: number
}

export interface DirEntry {
  name: string
  path: string
  repo: boolean
}

export interface DirListing {
  dir: string
  dirRepo: boolean
  entries: DirEntry[]
}

export interface ActionResult {
  ok: boolean
  output: string
}

/** Which diff to load: a file in a commit, or a file in the working copy. */
export type DiffTarget =
  | { commit: string; path: string; oldPath?: string }
  | { scope: 'staged' | 'unstaged'; path: string; oldPath?: string }
