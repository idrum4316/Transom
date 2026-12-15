import { describe, expect, it } from 'vitest'
import type { DiffHunk, DiffLine, FileDiff } from '../api/types'
import { diffKeys, hunkTarget, keyRange, lineKey, lineNumbers, pickedIn } from './lineselect'

const ctx = (o: number, n: number): DiffLine => ({ kind: 'ctx', old: o, new: n, text: '' })
const del = (n: number): DiffLine => ({ kind: 'del', old: n, text: '' })
const add = (n: number): DiffLine => ({ kind: 'add', new: n, text: '' })
const hunk = (...lines: DiffLine[]): DiffHunk => ({ oldStart: 1, oldLines: 0, newStart: 1, newLines: 0, lines })

// Two hunks: line 2 replaced by two lines, and line 20 deleted.
const first = hunk(ctx(1, 1), del(2), add(2), add(3), ctx(3, 4))
const second = hunk(ctx(19, 20), del(20), ctx(21, 21))
const diff: FileDiff = { path: 'f', status: 'modified', additions: 2, deletions: 2, hunks: [first, second] }

describe('line selection', () => {
  it('keys changed lines by side and number, and skips context', () => {
    expect(lineKey(del(7))).toBe('-7')
    expect(lineKey(add(7))).toBe('+7')
    expect(lineKey(ctx(7, 8))).toBeUndefined()
    expect(diffKeys(diff)).toEqual(['-2', '+2', '+3', '-20'])
  })

  it('selects a range either way round, across hunks', () => {
    const keys = diffKeys(diff)
    expect(keyRange(keys, '+2', '-20')).toEqual(['+2', '+3', '-20'])
    expect(keyRange(keys, '-20', '+2')).toEqual(['+2', '+3', '-20'])
    expect(keyRange(keys, '+3', '+3')).toEqual(['+3'])
    // An anchor that is gone selects just the line clicked.
    expect(keyRange(keys, '+99', '-2')).toEqual(['-2'])
  })

  it('acts on the whole hunk unless lines in it are selected', () => {
    expect(hunkTarget(first, new Set())).toEqual(['-2', '+2', '+3'])
    expect(hunkTarget(first, new Set(['-20']))).toEqual(['-2', '+2', '+3'])
    // A selection reaching into the hunk is taken whole, from both hunks.
    expect(hunkTarget(first, new Set(['+3', '-20']))).toEqual(['+3', '-20'])
  })

  it('reports the selected lines of each hunk', () => {
    const selected = new Set(['+3', '-20'])
    expect(pickedIn(first, selected)).toBe('+3')
    expect(pickedIn(second, selected)).toBe('-20')
    expect(pickedIn(second, new Set(['+3']))).toBe('')
  })

  it('turns keys into the numbers the server takes', () => {
    expect(lineNumbers(['-2', '+3', '-20'])).toEqual({ old: [2, 20], new: [3] })
  })
})
