import { describe, expect, it } from 'vitest'
import { branchMeta, describeUpstream, upstreamState } from './upstream'

const local = { ahead: 0, behind: 0 }
const synced = { ...local, upstream: 'origin/topic' }
const gone = { ...synced, gone: true }

describe('upstreamState', () => {
  it('tells apart no upstream, one that exists and one that is gone', () => {
    expect(upstreamState(local)).toBe('none')
    expect(upstreamState({ ...local, upstream: '' })).toBe('none')
    expect(upstreamState(synced)).toBe('tracking')
    expect(upstreamState(gone)).toBe('gone')
  })
})

describe('describeUpstream', () => {
  it('names the upstream and how the branch compares with it', () => {
    expect(describeUpstream(local)).toBe('No upstream')
    expect(describeUpstream(synced)).toBe('Tracks origin/topic, up to date')
    expect(describeUpstream({ ...synced, ahead: 2, behind: 1 })).toBe('Tracks origin/topic, 2 ahead, 1 behind')
    expect(describeUpstream({ ...synced, behind: 3 })).toBe('Tracks origin/topic, 3 behind')
    expect(describeUpstream(gone)).toBe('Tracks origin/topic, which no longer exists')
  })
})

describe('branchMeta', () => {
  it('puts counts first, then merged, then the upstream', () => {
    expect(branchMeta({ ...synced, ahead: 2, behind: 1, merged: true })).toEqual({ text: '↑2 ↓1', strong: true })
    expect(branchMeta({ ...gone, merged: true }).text).toBe('merged')
    expect(branchMeta(gone).text).toBe('gone')
    expect(branchMeta(synced).text).toBe('synced')
    expect(branchMeta(local).text).toBe('local')
  })
})
