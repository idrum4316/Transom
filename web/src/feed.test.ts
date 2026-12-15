import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Change, Status } from './api/types'
import { followChanges, staleAfter } from './feed'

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

describe('followChanges', () => {
  class FakeEventSource {
    static CLOSED = 2
    static all: FakeEventSource[] = []
    readyState = 0
    onopen: (() => void) | null = null
    onmessage: ((e: MessageEvent<string>) => void) | null = null
    onerror: (() => void) | null = null
    constructor() {
      FakeEventSource.all.push(this)
    }
    close() {
      this.readyState = FakeEventSource.CLOSED
    }
  }

  const page = (visibilityState: 'visible' | 'hidden') => {
    const doc = Object.assign(new EventTarget(), { visibilityState })
    vi.stubGlobal('document', doc)
    vi.stubGlobal('EventSource', FakeEventSource)
    FakeEventSource.all = []
    return (state: 'visible' | 'hidden') => {
      doc.visibilityState = state
      doc.dispatchEvent(new Event('visibilitychange'))
    }
  }
  const open = () => FakeEventSource.all.filter((es) => es.readyState !== FakeEventSource.CLOSED)

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('closes the stream while the tab is hidden and reopens it when shown', () => {
    const show = page('visible')
    const live: boolean[] = []
    const stop = followChanges('r', () => {}, (l) => live.push(l))
    expect(open()).toHaveLength(1)
    open()[0].onopen?.()

    show('hidden')
    expect(open()).toHaveLength(0)
    expect(live).toEqual([true, false])

    show('visible')
    expect(open()).toHaveLength(1)
    expect(FakeEventSource.all).toHaveLength(2)

    stop()
    expect(open()).toHaveLength(0)
    show('visible')
    expect(open()).toHaveLength(0)
  })

  it('waits to open the stream in a tab that starts hidden', () => {
    const show = page('hidden')
    const stop = followChanges('r', () => {}, () => {})
    expect(FakeEventSource.all).toHaveLength(0)
    show('visible')
    expect(open()).toHaveLength(1)
    stop()
  })
})
