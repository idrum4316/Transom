import type { DiffHunk, DiffLine, FileDiff } from '../api/types'

export interface SplitRow {
  left?: DiffLine
  right?: DiffLine
}

/**
 * Pairs the lines of a hunk for side-by-side display. A run of deletions is
 * lined up with the additions that replace it; whichever side is shorter is
 * left empty.
 */
export function splitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = []
  let dels: DiffLine[] = []
  let adds: DiffLine[] = []
  const flush = () => {
    const n = Math.max(dels.length, adds.length)
    for (let i = 0; i < n; i++) rows.push({ left: dels[i], right: adds[i] })
    dels = []
    adds = []
  }
  for (const line of lines) {
    if (line.kind === 'del') {
      // A deletion after additions starts a new change.
      if (adds.length > 0) flush()
      dels.push(line)
    } else if (line.kind === 'add') {
      adds.push(line)
    } else {
      flush()
      rows.push({ left: line, right: line })
    }
  }
  flush()
  return rows
}

// A hunk that adds nothing names the line it follows, not the line it starts on.
const firstNew = (h: DiffHunk) => (h.newLines === 0 ? h.newStart + 1 : h.newStart)
const afterNew = (h: DiffHunk) => firstNew(h) + h.newLines

/**
 * Unchanged lines hidden before each hunk, plus those after the last one
 * (index hunks.length) when the file's length is known.
 */
export function hiddenLines(diff: FileDiff): number[] {
  const gaps: number[] = []
  let next = 1
  for (const h of diff.hunks) {
    gaps.push(Math.max(0, firstNew(h) - next))
    next = afterNew(h)
  }
  gaps.push(diff.newTotal ? Math.max(0, diff.newTotal - next + 1) : 0)
  return gaps
}

export function hunkHeader(h: DiffHunk): string {
  const head = `@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`
  return h.section ? `${head} ${h.section}` : head
}
