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
