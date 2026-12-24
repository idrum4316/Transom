import type { DiffLine, FileDiff } from '../api/types'
import { hiddenLines } from '../lib/diffrows'
import { languageOf, type Language } from './languages'
import type { Source } from './protocol'
import type { PackedTokens } from './tokens'

export type DiffSide = 'old' | 'new'

/** The most lines the server puts in a diff; maxDiffLines in internal/git/diff.go. */
const MAX_DIFF_LINES = 10_000
/** Text beyond this, on both sides together, is left plain. */
const MAX_CHARS = 1_500_000
/** Longer lines are left plain: they are minified or data, and would take thousands of elements. */
const MAX_LINE = 1000

/** Consecutive lines of one side of a file. */
interface Run {
  /** The number of the first line. */
  first: number
  lines: string[]
  language: Language
}

type Runs = Record<DiffSide, Run[]>

/** Whether any of a diff can be highlighted. */
export function canHighlight(diff: FileDiff): boolean {
  if (diff.hunks.length === 0 || diff.binary || diff.submodule || diff.nested) return false
  return !!(languageOf(diff.path) ?? languageOf(diff.oldPath ?? ''))
}

/**
 * Whether highlighting a diff well takes the lines it leaves out. A hunk can
 * start inside a comment or a string that opened above it, which only the
 * whole file tells. Not asked for when the server would cut that short.
 */
export function needsWholeFile(diff: FileDiff): boolean {
  if (diff.truncated || (diff.newTotal ?? 0) > MAX_DIFF_LINES) return false
  // A deleted file is all there; otherwise it takes newTotal to know what follows the last hunk.
  if (diff.status === 'deleted') return false
  return !diff.newTotal || hiddenLines(diff).some((n) => n > 0)
}

function runsOf(diff: FileDiff): Runs {
  const side = (side: DiffSide, path: string): Run[] => {
    const language = languageOf(path)
    if (!language) return []
    const other = side === 'old' ? 'add' : 'del'
    return diff.hunks.flatMap((hunk) => {
      const own = hunk.lines.filter((l) => l.kind !== other)
      if (own.length === 0) return []
      return { first: own[0][side] ?? 0, lines: own.map((l) => l.text), language }
    })
  }
  return { old: side('old', diff.oldPath ?? diff.path), new: side('new', diff.path) }
}

/**
 * The tokens of a diff's lines. A line is looked up by number but matched by
 * text, so highlights can stand in for those of a newer diff of the same
 * file: a line that moved is found by its text, and one that changed is
 * plain. That keeps colours in place while a live diff is highlighted again.
 */
export class DiffHighlights {
  private readonly runs: Runs
  private readonly tokens: Record<DiffSide, PackedTokens[]>
  private byText?: Map<string, Uint16Array>

  constructor(runs: Runs, tokens: PackedTokens[]) {
    this.runs = runs
    this.tokens = { old: tokens.slice(0, runs.old.length), new: tokens.slice(runs.old.length) }
  }

  /** The line's tokens as pairs of end column and kind, as in PackedTokens; undefined when it is plain. */
  get(line: DiffLine, side: DiffSide): Uint16Array | undefined {
    if (line.text === '' || line.text.length > MAX_LINE) return undefined
    const n = line[side] ?? 0
    const runs = this.runs[side]
    // The last run that starts at or before the line.
    let lo = 0
    let hi = runs.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (runs[mid].first <= n) lo = mid + 1
      else hi = mid
    }
    const run = runs[lo - 1]
    if (run && run.lines[n - run.first] === line.text) return this.at(side, lo - 1, n - run.first)
    return this.find(line.text)
  }

  private at(side: DiffSide, run: number, i: number): Uint16Array {
    const { index, data } = this.tokens[side][run]
    return data.subarray(index[i], index[i + 1])
  }

  private find(text: string): Uint16Array | undefined {
    if (!this.byText) {
      this.byText = new Map()
      for (const side of ['old', 'new'] as const) {
        this.runs[side].forEach((run, r) => {
          run.lines.forEach((line, i) => this.byText!.set(line, this.at(side, r, i)))
        })
      }
    }
    return this.byText.get(text)
  }
}

type Highlight = (sources: Source[], signal?: AbortSignal) => Promise<PackedTokens[] | null>

/** Highlights the lines a diff shows, each hunk on its own; null when there is too much of it. */
export async function highlightDiff(
  diff: FileDiff,
  highlight: Highlight,
  signal?: AbortSignal,
): Promise<DiffHighlights | null> {
  const runs = runsOf(diff)
  const sources = [...runs.old, ...runs.new].map((r) => ({ language: r.language, text: r.lines.join('\n') }))
  if (sources.reduce((n, s) => n + s.text.length, 0) > MAX_CHARS) return null
  const tokens = await highlight(sources, signal)
  return tokens && new DiffHighlights(runs, tokens)
}
