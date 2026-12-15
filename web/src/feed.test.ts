import { describe, expect, it } from 'vitest'
import type { Change, Status } from './api/types'
import { staleAfter } from './feed'

const status = (refsHash: string, worktreeHash: string) => ({ refsHash, worktreeHash }) as Status
const change = (refsHash: string, worktreeHash: string): Change => ({ refsHash, worktreeHash })

describe('staleAfter', () => {
  it('reloads nothing when status already matches the first change', () => {
    expect(staleAfter(change('r', 'w'), status('r', 'w'), undefined)).toEqual({ status: false, worktree: false })
  })

  it('reloads status, and diffs, before any status has loaded', () => {
    expect(staleAfter(change('r', 'w'), undefined, undefined)).toEqual({ status: true, worktree: true })
  })

  it('reloads status but not diffs when only refs moved', () => {
    expect(staleAfter(change('r2', 'w'), status('r', 'w'), change('r', 'w'))).toEqual({
      status: true,
      worktree: false,
    })
  })

  it('reloads both when the working copy changed', () => {
    expect(staleAfter(change('r', 'w2'), status('r', 'w'), change('r', 'w'))).toEqual({
      status: true,
      worktree: true,
    })
  })

  it('still reloads diffs when status caught up first, as after an action', () => {
    expect(staleAfter(change('r', 'w2'), status('r', 'w2'), change('r', 'w'))).toEqual({
      status: false,
      worktree: true,
    })
  })
})
