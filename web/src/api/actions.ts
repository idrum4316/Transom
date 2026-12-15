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
  discard: { paths: string[] }
  commit: { message: string; amend?: boolean }
  checkout: { ref: string; kind: 'branch' | 'remote' | 'commit' | 'tag' }
  branch: { name: string; startPoint?: string; checkout?: boolean }
  'branch-delete': { name: string; force?: boolean }
  /** An empty or missing ref tags HEAD. */
  tag: { name: string; ref?: string }
  'tag-delete': { name: string }
  fetch: undefined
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

export type ActionName = keyof ActionBodies

/**
 * Cached data an action can change, refreshed once it finishes:
 *
 * - `status`: the working copy, index and in-progress operation;
 * - `worktree`: diffs of working-copy files (only the open one refetches);
 * - `refs`: branches, tags, remotes and stashes.
 *
 * History, commits and refs are also reloaded whenever the status poll's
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

/** What each action refreshes; see Refresh. */
export const actionRefreshes: { readonly [K in ActionName]: readonly Refresh[] } = {
  stage: workingCopy,
  unstage: workingCopy,
  discard: workingCopy,
  commit: workingCopy,
  checkout: workingCopy,
  branch: workingCopy,
  'branch-delete': workingCopy,
  tag: workingCopy,
  'tag-delete': workingCopy,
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
