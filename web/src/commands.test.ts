import { describe, expect, it, vi } from 'vitest'
import type { Actions } from './actions'
import {
  branchCommands,
  commitCommands,
  menuEntries,
  remoteCommands,
  repoCommands,
  stashCommands,
  tagCommands,
  type CommitCtx,
  type RepoCtx,
} from './commands'

const repo = (over: Partial<RepoCtx> = {}): RepoCtx => ({
  actions: {} as Actions,
  branch: 'main',
  detached: false,
  defaultBranch: 'main',
  head: 'h'.repeat(40),
  upstream: 'origin/main',
  state: '',
  ...over,
})

const commit = (over: Partial<CommitCtx> = {}): CommitCtx => ({
  ...repo(),
  hash: 'a'.repeat(40),
  subject: 'Fix it',
  isHead: false,
  ...over,
})

describe('command registry', () => {
  it('gives every command a unique id', () => {
    const ids = [repoCommands, commitCommands, branchCommands, tagCommands, stashCommands, remoteCommands].flatMap((g) =>
      Object.values(g).map((c) => c.id),
    )
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('offers no cherry-pick, check-out or reset on HEAD', () => {
    const head = commit({ isHead: true })
    expect(commitCommands.cherryPick.enabled(head)).toBe(false)
    expect(commitCommands.checkout.enabled(head)).toBe(false)
    expect(commitCommands.reset.enabled(head)).toBe(false)
    expect(commitCommands.revert.enabled(head)).toBe(true)

    const other = commit()
    expect(commitCommands.cherryPick.enabled(other)).toBe(true)
    expect(commitCommands.checkout.enabled(other)).toBe(true)
    expect(commitCommands.reset.enabled(other)).toBe(true)
  })

  it('offers no reset while HEAD is detached', () => {
    expect(commitCommands.reset.enabled(commit({ branch: '', detached: true }))).toBe(false)
  })

  it('names the target in palette titles but not in menu labels', () => {
    const c = commit()
    expect(commitCommands.cherryPick.label(c)).toBe('Cherry-pick onto main…')
    expect(commitCommands.cherryPick.title?.(c)).toBe('Cherry-pick aaaaaaa onto main…')
    expect(commitCommands.reset.title?.(commit({ branch: '' }))).toBe('Reset HEAD to aaaaaaa…')
  })

  it('keeps branch operations off the current branch', () => {
    const current = { ...repo(), name: 'main', local: { name: 'main', current: true } as never }
    expect(branchCommands.checkout.enabled(current)).toBe(false)
    expect(branchCommands.merge.enabled(current)).toBe(false)
    expect(branchCommands.delete.enabled(current)).toBe(false)
    const remote = { ...repo(), name: 'origin/main' }
    expect(branchCommands.checkout.enabled(remote)).toBe(true)
    expect(branchCommands.delete.enabled(remote)).toBe(false)
    expect(branchCommands.rebase.enabled({ ...remote, branch: '' })).toBe(false)
  })

  it('offers nothing on a remote that is no longer configured', () => {
    const remote = { name: 'origin', url: 'example.com/a', configUrl: 'https://example.com/a.git', branches: [] }
    for (const cmd of Object.values(remoteCommands)) {
      expect(cmd.enabled({ ...repo(), remote })).toBe(true)
      expect(cmd.enabled({ ...repo(), remote: { ...remote, url: '', configUrl: '' } })).toBe(false)
    }
  })

  it('compares a branch from the default branch, naming the other one', () => {
    const compare = vi.fn()
    const actions = { compare } as unknown as Actions
    const main = { ...repo({ actions }), name: 'main', local: { name: 'main', current: true } as never }
    expect(branchCommands.compare.enabled(main)).toBe(false)

    const fix = { ...repo({ actions, branch: 'fix' }), name: 'main', local: { name: 'main' } as never }
    expect(branchCommands.compare.label(fix)).toBe('Compare with fix')
    branchCommands.compare.run(fix)
    expect(compare).toHaveBeenCalledWith({ from: 'refs/heads/main', to: 'refs/heads/fix' })
  })

  it('only offers continue, abort and pop when there is something to act on', () => {
    expect(repoCommands.continue.enabled(repo())).toBe(false)
    expect(repoCommands.abort.enabled(repo({ state: 'merge' }))).toBe(true)
    expect(repoCommands.popLatestStash.enabled(repo())).toBe(false)
  })

  it('builds menu entries that run the command', () => {
    const cherryPick = vi.fn()
    const ctx = commit({ actions: { cherryPick } as unknown as Actions })
    const [entry, sep] = menuEntries(ctx, [commitCommands.cherryPick, 'separator'])
    expect(sep).toBe('separator')
    if (!entry || entry === 'separator' || !('label' in entry)) throw new Error('expected an item')
    expect(entry).toMatchObject({ label: 'Cherry-pick onto main…', icon: 'cherry', disabled: false })
    entry.onSelect()
    expect(cherryPick).toHaveBeenCalledWith(ctx.hash, 'Fix it')
  })
})
