/**
 * The request body of every mutating action, by name. The server
 * (internal/server/actions.go) decodes each strictly: unknown fields and
 * missing required ones are refused with a 400. TestActionNamesMatchClient
 * checks that both sides know the same names, so keep one action per line.
 *
 * Actions that take no body map to `undefined`.
 */
export interface ActionBodies {
  stage: { paths: string[] } | { all: true }
  unstage: { paths: string[] } | { all: true }
  /**
   * Stages some changes of a file's unstaged diff: deletions by their old
   * line numbers, additions by their new ones. version is the FileDiff's;
   * if the file has changed since, the server answers 409 and stages nothing.
   */
  'stage-lines': LinesBody
  /** Unstages some changes of a file's staged diff, as stage-lines stages them. */
  'unstage-lines': LinesBody & { oldPath?: string }
  /**
   * Throws away some changes of a file's unstaged diff, named as for
   * stage-lines: those lines of the work tree go back to the index's.
   * Discarding every line of an untracked file deletes it.
   */
  'discard-lines': LinesBody
  discard: { paths: string[] }
  commit: { message: string; amend?: boolean }
  checkout: { ref: string; kind: 'branch' | 'remote' | 'commit' | 'tag' }
  branch: { name: string; startPoint?: string; checkout?: boolean }
  'branch-delete': { name: string; force?: boolean }
  /** An empty or missing ref tags HEAD. */
  tag: { name: string; ref?: string }
  'tag-delete': { name: string }
  /** Configures a remote without contacting it. */
  'remote-add': { name: string; url: string }
  /** Renames a remote, changes its fetch URL, or both; what is left out stays. */
  'remote-edit': { name: string; newName?: string; url?: string }
  'remote-remove': { name: string }
  /** Fetches one remote, or all of them when none is named. */
  fetch: { remote?: string }
  /** An empty mode follows the repository's git config. */
  pull: { mode?: '' | 'rebase' | 'ff-only' }
  push: { force?: boolean }
  stash: { message?: string; includeUntracked?: boolean }
  'stash-apply': { index: number }
  'stash-pop': { index: number }
  'stash-drop': { index: number }
  'cherry-pick': { ref: string }
  revert: { ref: string }
  reset: { ref: string; mode: 'soft' | 'mixed' | 'hard' }
  merge: { ref: string }
  rebase: { ref: string }
  continue: undefined
  abort: undefined
}

/** Changed lines of one file's diff, by number; see stage-lines. */
export interface LinesBody {
  path: string
  version: string
  old: number[]
  new: number[]
}

export type ActionName = keyof ActionBodies

/**
 * Actions that talk to a remote, and so may take minutes or hang. The server
 * answers them at once with a Job, followed until it ends and cancellable
 * meanwhile; the others answer with an ActionResult once git is done.
 * TestActionNamesMatchClient checks this list against the server's.
 */
export const jobActions = ['fetch', 'pull', 'push'] as const satisfies readonly ActionName[]

export type JobAction = (typeof jobActions)[number]

export function isJobAction(action: ActionName): action is JobAction {
  return (jobActions as readonly ActionName[]).includes(action)
}

/**
 * Cached data an action can change, refreshed once it finishes:
 *
 * - `status`: the working copy, index and in-progress operation;
 * - `worktree`: diffs of working-copy files (only the open one refetches);
 * - `refs`: branches, tags, remotes and stashes.
 *
 * History, commits and refs are also reloaded whenever status's
 * refsHash changes, which it does when any ref or HEAD moves. So an action
 * that moves a ref need not list them; list only what refsHash can't see.
 */
export type Refresh = 'status' | 'worktree' | 'refs'

const workingCopy = ['status', 'worktree'] as const
/**
 * Dropping or popping an older stash rewrites the stash reflog without
 * moving refs/stash, so refsHash stays the same and refs must be reloaded.
 */
const stashes = ['status', 'worktree', 'refs'] as const
/**
 * Push sets the upstream of a branch that has none. When the remote branch
 * already sits at the same commit, only git config changes, so refsHash stays
 * the same and refs (which report each branch's upstream) must be reloaded.
 */
const withRefs = stashes
/** Remotes and upstreams are git config, which refsHash does not cover. */
const remotes = ['status', 'refs'] as const

/** What each action refreshes; see Refresh. */
export const actionRefreshes: { readonly [K in ActionName]: readonly Refresh[] } = {
  stage: workingCopy,
  unstage: workingCopy,
  'stage-lines': workingCopy,
  'unstage-lines': workingCopy,
  'discard-lines': workingCopy,
  discard: workingCopy,
  commit: workingCopy,
  checkout: workingCopy,
  branch: workingCopy,
  'branch-delete': workingCopy,
  tag: workingCopy,
  'tag-delete': workingCopy,
  'remote-add': remotes,
  'remote-edit': remotes,
  'remote-remove': remotes,
  fetch: workingCopy,
  pull: workingCopy,
  push: withRefs,
  stash: stashes,
  'stash-apply': stashes,
  'stash-pop': stashes,
  'stash-drop': stashes,
  'cherry-pick': workingCopy,
  revert: workingCopy,
  reset: workingCopy,
  merge: workingCopy,
  rebase: workingCopy,
  continue: workingCopy,
  abort: workingCopy,
}
