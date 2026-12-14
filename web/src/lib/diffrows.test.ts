import { describe, expect, it } from 'vitest'
import type { DiffLine, FileDiff } from '../api/types'
import { hiddenLines, splitRows } from './diffrows'
import { diffBars, initials, reflow, relativeDate, splitPath } from './format'

const ctx = (n: number): DiffLine => ({ kind: 'ctx', old: n, new: n, text: `c${n}` })
const del = (n: number): DiffLine => ({ kind: 'del', old: n, text: `d${n}` })
const add = (n: number): DiffLine => ({ kind: 'add', new: n, text: `a${n}` })

describe('splitRows', () => {
  it('pairs a replaced line with its replacement and pads the rest', () => {
    const rows = splitRows([ctx(1), del(2), add(2), add(3), add(4), ctx(3)])
    expect(rows.map((r) => [r.left?.text, r.right?.text])).toEqual([
      ['c1', 'c1'],
      ['d2', 'a2'],
      [undefined, 'a3'],
      [undefined, 'a4'],
      ['c3', 'c3'],
    ])
  })

  it('starts a new pair when deletions follow additions', () => {
    const rows = splitRows([add(1), del(5), add(2)])
    expect(rows.map((r) => [r.left?.text, r.right?.text])).toEqual([
      [undefined, 'a1'],
      ['d5', 'a2'],
    ])
  })
})

describe('hiddenLines', () => {
  const diff = (hunks: [number, number][], newTotal?: number): FileDiff => ({
    path: 'f',
    status: 'modified',
    additions: 0,
    deletions: 0,
    newTotal,
    hunks: hunks.map(([newStart, newLines]) => ({ oldStart: newStart, oldLines: newLines, newStart, newLines, lines: [] })),
  })

  it('counts the lines between hunks and after the last one', () => {
    // Hunks cover new lines 1–10 and 24–38 of a 52-line file.
    expect(hiddenLines(diff([[1, 10], [24, 15]], 52))).toEqual([0, 13, 14])
  })

  it('reports nothing after the last hunk when the length is unknown', () => {
    expect(hiddenLines(diff([[5, 3]]))).toEqual([4, 0])
  })

  it('handles a hunk that only deletes', () => {
    // "@@ -5,2 +4,0 @@" removes two lines after new line 4.
    expect(hiddenLines(diff([[4, 0]], 10))).toEqual([4, 6])
  })
})

describe('format', () => {
  it('fills diff bars by size and balance', () => {
    expect(diffBars(48, 6)).toEqual({ add: 4, del: 1 })
    expect(diffBars(72, 0)).toEqual({ add: 5, del: 0 })
    expect(diffBars(31, 2)).toEqual({ add: 3, del: 1 })
    expect(diffBars(3, 0)).toEqual({ add: 1, del: 0 })
    expect(diffBars(0, 0)).toEqual({ add: 0, del: 0 })
  })

  it('describes dates relative to now', () => {
    const now = new Date(2026, 11, 14, 13, 24)
    const at = (d: Date) => Math.floor(d.getTime() / 1000)
    expect(relativeDate(at(new Date(2026, 11, 14, 13, 12)), now)).toBe('12 min ago')
    expect(relativeDate(at(new Date(2026, 11, 14, 8, 24)), now)).toBe('5 hr ago')
    expect(relativeDate(at(new Date(2026, 11, 13, 16, 0)), now)).toBe('Yesterday')
    expect(relativeDate(at(new Date(2026, 11, 9, 15, 0)), now)).toBe('Dec 9')
    expect(relativeDate(at(new Date(2025, 10, 21, 10, 0)), now)).toBe('Nov 21, 2025')
  })

  it('derives initials and splits paths', () => {
    expect(initials('Maya Chen')).toBe('MC')
    expect(initials('jonah')).toBe('J')
    expect(initials('Ana María de la Cruz')).toBe('AC')
    expect(splitPath('src/checkout/Step.tsx')).toEqual(['src/checkout/', 'Step.tsx'])
    expect(splitPath('README.md')).toEqual(['', 'README.md'])
  })

  it('reflows wrapped prose but keeps lists and trailers', () => {
    const body = 'Shows the button behind the\nflag and routes it.\n\n- one\n- two\n\nSigned-off-by: A <a@x>\nReviewed-by: B <b@x>'
    expect(reflow(body)).toBe(
      'Shows the button behind the flag and routes it.\n\n- one\n- two\n\nSigned-off-by: A <a@x>\nReviewed-by: B <b@x>',
    )
  })
})
