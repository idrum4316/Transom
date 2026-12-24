import type { DiffHunk, DiffLine, FileDiff } from '../api/types'

/**
 * Picking changed lines out of a working-copy diff, to stage or unstage on
 * their own. A changed line is known by a key: "-" and its old number for a
 * deletion, "+" and its new number for an addition. The numbers are unique
 * on each side and stay the same however much context the diff shows.
 */
export type LineKey = string

export function lineKey(line: DiffLine): LineKey | undefined {
  if (line.kind === 'del') return `-${line.old}`
  if (line.kind === 'add') return `+${line.new}`
  return undefined
}

/** The changed lines of a hunk, in the order the unified view lists them. */
export function hunkKeys(hunk: Pick<DiffHunk, 'lines'>): LineKey[] {
  return hunk.lines.flatMap((line) => lineKey(line) ?? [])
}

/** Every changed line of a diff, in the order the unified view lists them. */
export function diffKeys(diff: FileDiff): LineKey[] {
  return diff.hunks.flatMap(hunkKeys)
}

/** The changed lines from a to b, whichever comes first, in the order of keys. */
export function keyRange(keys: readonly LineKey[], a: LineKey, b: LineKey): LineKey[] {
  const i = keys.indexOf(a)
  const j = keys.indexOf(b)
  if (j < 0) return []
  if (i < 0) return [b]
  return keys.slice(Math.min(i, j), Math.max(i, j) + 1)
}

/**
 * What a hunk's button acts on: the whole selection when any of it lies in
 * the hunk, so that lines picked across hunks go in one step; otherwise
 * every change in the hunk.
 */
export function hunkTarget(hunk: DiffHunk, selected: ReadonlySet<LineKey>): LineKey[] {
  const own = hunkKeys(hunk)
  return own.some((k) => selected.has(k)) ? [...selected] : own
}

/** The selected keys among the lines of a hunk, or of part of one, as one string that stays equal while they do. */
export function pickedIn(hunk: Pick<DiffHunk, 'lines'>, selected: ReadonlySet<LineKey>): string {
  if (selected.size === 0) return ''
  return hunkKeys(hunk)
    .filter((k) => selected.has(k))
    .join(' ')
}

/** Line numbers as the stage-lines action takes them. */
export function lineNumbers(keys: Iterable<LineKey>): { old: number[]; new: number[] } {
  const out = { old: [] as number[], new: [] as number[] }
  for (const k of keys) (k[0] === '-' ? out.old : out.new).push(Number(k.slice(1)))
  return out
}
