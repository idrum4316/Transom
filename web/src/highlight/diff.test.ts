import { describe, expect, it, vi } from 'vitest'
import type { DiffHunk, DiffLine, FileDiff } from '../api/types'
import { canHighlight, highlightDiff, needsWholeFile } from './diff'
import { loadLanguage, tokenize } from './grammars'
import type { Source } from './protocol'
import { TOKEN_KINDS } from './tokens'

const ctx = (old: number, now: number, text: string): DiffLine => ({ kind: 'ctx', old, new: now, text })
const del = (old: number, text: string): DiffLine => ({ kind: 'del', old, text })
const add = (now: number, text: string): DiffLine => ({ kind: 'add', new: now, text })

function hunk(...lines: DiffLine[]): DiffHunk {
  const olds = lines.filter((l) => l.kind !== 'add')
  const news = lines.filter((l) => l.kind !== 'del')
  return {
    oldStart: olds[0]?.old ?? 0,
    oldLines: olds.length,
    newStart: news[0]?.new ?? 0,
    newLines: news.length,
    lines,
  }
}

const diffOf = (hunks: DiffHunk[], more: Partial<FileDiff> = {}): FileDiff => ({
  path: 'a.go',
  status: 'modified',
  additions: 0,
  deletions: 0,
  hunks,
  version: '1..2',
  ...more,
})

const highlight = async (sources: Source[]) => {
  await Promise.all(sources.map((s) => loadLanguage(s.language)))
  return sources.map((s) => tokenize(s.text, s.language))
}

const kinds = (tokens: Uint16Array | undefined) =>
  tokens && [...tokens].filter((_, i) => i % 2 === 1).map((k) => TOKEN_KINDS[k])

describe('highlightDiff', () => {
  it('reads each side on its own', async () => {
    // Only the old side is a comment.
    const lines = [del(1, '/*'), add(1, '//'), ctx(2, 2, 'return'), del(3, '*/'), add(3, '//')]
    const h = await highlightDiff(diffOf([hunk(...lines)]), highlight)
    expect(kinds(h!.get(lines[2], 'old'))).toEqual(['comment'])
    expect(kinds(h!.get(lines[2], 'new'))).toEqual(['keyword'])
  })

  it('finds lines in any hunk by number', async () => {
    const a = ctx(5, 5, 'return')
    const b = ctx(90, 95, '// x')
    const h = await highlightDiff(diffOf([hunk(a), hunk(b)]), highlight)
    expect(kinds(h!.get(a, 'new'))).toEqual(['keyword'])
    expect(kinds(h!.get(b, 'old'))).toEqual(['comment'])
    expect(kinds(h!.get(b, 'new'))).toEqual(['comment'])
  })

  it('stands in for a newer diff by matching text', async () => {
    const h = await highlightDiff(diffOf([hunk(ctx(1, 1, 'x()'), ctx(2, 2, 'return'))]), highlight)
    expect(kinds(h!.get(ctx(9, 9, 'return'), 'new'))).toEqual(['keyword'])
    expect(h!.get(ctx(2, 2, 'return nil'), 'new')).toBeUndefined()
  })

  it('leaves very long lines and very large diffs plain', async () => {
    const long = add(1, 'return ' + 'x'.repeat(2000))
    const h = await highlightDiff(diffOf([hunk(long)]), highlight)
    expect(h!.get(long, 'new')).toBeUndefined()

    const spy = vi.fn(highlight)
    const big = Array.from({ length: 800 }, (_, i) => add(i + 1, 'x'.repeat(2000)))
    expect(await highlightDiff(diffOf([hunk(...big)]), spy)).toBeNull()
    expect(spy).not.toHaveBeenCalled()
  })

  it('uses the old name for the old side of a rename', async () => {
    const spy = vi.fn(highlight)
    await highlightDiff(diffOf([hunk(ctx(1, 1, 'x'))], { path: 'a.ts', oldPath: 'a.js' }), spy)
    expect(spy.mock.calls[0][0].map((s) => s.language)).toEqual(['javascript', 'typescript'])
  })
})

describe('needsWholeFile', () => {
  const h = [hunk(ctx(1, 1, 'a'), ctx(2, 2, 'b'))]
  it.each([
    ['lines hidden after the hunk', diffOf(h, { newTotal: 9 }), true],
    ['lines hidden before the hunk', diffOf([hunk(ctx(4, 4, 'a'))], { newTotal: 4 }), true],
    ['an unknown length', diffOf(h), true],
    ['everything shown', diffOf(h, { newTotal: 2 }), false],
    ['a deleted file', diffOf([hunk(del(1, 'a'))], { status: 'deleted' }), false],
    ['a file too long to send', diffOf(h, { newTotal: 20_000 }), false],
    ['a truncated diff', diffOf(h, { newTotal: 9, truncated: true }), false],
  ])('%s', (_, diff, want) => {
    expect(needsWholeFile(diff)).toBe(want)
  })
})

describe('canHighlight', () => {
  it('takes known languages with lines to show', () => {
    const h = [hunk(add(1, 'a'))]
    expect(canHighlight(diffOf(h))).toBe(true)
    expect(canHighlight(diffOf([]))).toBe(false)
    expect(canHighlight(diffOf(h, { path: 'LICENSE' }))).toBe(false)
    expect(canHighlight(diffOf(h, { binary: true }))).toBe(false)
  })
})
