import { describe, expect, it } from 'vitest'
import { CommitColors } from './lanes'

describe('CommitColors', () => {
  it('records colours and notifies subscribers with a new snapshot', () => {
    const store = new CommitColors()
    let calls = 0
    store.subscribe(() => calls++)
    const before = store.snapshot()
    store.record([
      ['a', 'red'],
      ['b', 'blue'],
    ])
    expect(calls).toBe(1)
    expect(store.snapshot()).not.toBe(before)
    expect(store.snapshot().get('a')).toBe('red')
    expect(before.size).toBe(0)
  })

  it('keeps its snapshot and stays quiet when nothing changes', () => {
    const store = new CommitColors()
    store.record([['a', 'red']])
    const snap = store.snapshot()
    let calls = 0
    store.subscribe(() => calls++)
    store.record([['a', 'red']])
    expect(calls).toBe(0)
    expect(store.snapshot()).toBe(snap)
  })

  it('stops notifying after unsubscribing', () => {
    const store = new CommitColors()
    let calls = 0
    const unsubscribe = store.subscribe(() => calls++)
    unsubscribe()
    store.record([['a', 'red']])
    expect(calls).toBe(0)
  })

  it('keeps each repository apart', () => {
    const one = new CommitColors()
    const two = new CommitColors()
    one.record([['a', 'red']])
    expect(two.snapshot().has('a')).toBe(false)
  })
})
