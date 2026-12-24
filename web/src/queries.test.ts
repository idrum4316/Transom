import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'
import type { ActionName } from './api/actions'
import { keys, refreshAfter, refreshAfterRefsMoved } from './queries'

const id = 'r'

/** A cache holding one of every kind of query, none of them stale. */
function seeded() {
  const qc = new QueryClient()
  const all = {
    status: keys.status(id),
    refs: keys.refs(id),
    log: keys.log(id, { scope: 'auto', hide: [], show: [] }, ''),
    logPage2: keys.log(id, { scope: 'local', hide: ['main'], show: [] }, 'fix'),
    inGraph: keys.inGraph(id, 'abc', { scope: 'current', hide: [], show: ['refs/tags/v1'] }),
    commit: keys.commit(id, 'abc'),
    branches: keys.commitBranches(id, 'abc'),
    comparison: keys.comparison(id, { from: 'refs/heads/main', to: 'refs/heads/fix' }),
    palette: keys.palette(id, 'fix'),
    recent: keys.recentCommits(id),
    commitDiff: keys.diff(id, { commit: 'abc', path: 'a.go' }, {}),
    comparedDiff: keys.diff(id, { commit: 'abc', base: 'def', path: 'a.go' }, {}),
    stagedDiff: keys.diff(id, { scope: 'staged', path: 'a.go' }, {}),
    unstagedDiff: keys.diff(id, { scope: 'unstaged', path: 'b.go' }, { full: true }),
    otherRepo: keys.status('other'),
  }
  for (const key of Object.values(all)) qc.setQueryData(key, {})
  return { qc, all }
}

async function invalidatedBy(action: ActionName) {
  const { qc, all } = seeded()
  await refreshAfter(qc, id, action)
  return Object.entries(all)
    .filter(([, key]) => qc.getQueryState(key)?.isInvalidated)
    .map(([name]) => name)
    .sort()
}

describe('refreshAfter', () => {
  it('refreshes only the working copy after staging', async () => {
    expect(await invalidatedBy('stage')).toEqual(['stagedDiff', 'status', 'unstagedDiff'])
  })

  it('leaves history to refsHash for actions that move refs', async () => {
    for (const action of ['commit', 'checkout', 'fetch', 'reset'] as const) {
      expect(await invalidatedBy(action)).toEqual(['stagedDiff', 'status', 'unstagedDiff'])
    }
  })

  it('refreshes refs after push, which may only set an upstream', async () => {
    expect(await invalidatedBy('push')).toEqual(['refs', 'stagedDiff', 'status', 'unstagedDiff'])
  })

  it('refreshes refs after changing remotes, which are only git config', async () => {
    for (const action of ['remote-add', 'remote-edit', 'remote-remove'] as const) {
      expect(await invalidatedBy(action)).toEqual(['refs', 'status'])
    }
  })

  it('refreshes refs after stash actions, which may not move refs/stash', async () => {
    for (const action of ['stash', 'stash-apply', 'stash-pop', 'stash-drop'] as const) {
      expect(await invalidatedBy(action)).toEqual(['refs', 'stagedDiff', 'status', 'unstagedDiff'])
    }
  })
})

describe('refreshAfterRefsMoved', () => {
  it('refreshes refs, history, commits, comparisons and searches, but not the working copy', async () => {
    const { qc, all } = seeded()
    await refreshAfterRefsMoved(qc, id)
    const invalidated = Object.entries(all)
      .filter(([, key]) => qc.getQueryState(key)?.isInvalidated)
      .map(([name]) => name)
      .sort()
    expect(invalidated).toEqual([
      'branches',
      'commit',
      'comparison',
      'inGraph',
      'log',
      'logPage2',
      'palette',
      'recent',
      'refs',
    ])
  })
})
