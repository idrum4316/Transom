/** Choosing what to compare, and naming it. */
import type { CompareMode, Comparison, Refs } from '../api/types'
import { graphRefs } from './followed'
import { shortHash } from './format'

/** Two revisions to compare; mode defaults to merge-base. */
export interface Compared {
  /** The older or receiving side. */
  from: string
  to: string
  mode?: CompareMode
}

const FULL_HASH = /^([0-9a-f]{40}|[0-9a-f]{64})$/

export const isHash = (rev: string) => FULL_HASH.test(rev)

/** How a revision is shown: a ref by its short name, a full hash cut short. */
export function revName(rev: string): string {
  return isHash(rev) ? shortHash(rev) : rev.replace(/^refs\/(heads|remotes|tags)\//, '')
}

/**
 * The revision a typed name stands for: the branch, remote branch or tag of
 * that name, in that order, by its full name so that git cannot take it for
 * another; anything else, such as a hash or main~3, as typed.
 */
export function revFor(text: string, refs: Refs | undefined): string {
  const name = text.trim()
  if (!refs) return name
  for (const r of graphRefs(refs).values()) if (r.name === name) return r.ref
  return name
}

/** The checked-out and default branches, by short name; branch is empty while HEAD is detached. */
interface Trunks {
  branch: string
  defaultBranch: string
}

/**
 * What to compare a branch with, given its full name: the checked-out
 * branch, or for that one the default branch. The default branch is always
 * the side compared from, as a pull request into it would be. Undefined
 * when there is no other branch to compare with.
 */
export function branchComparison(ref: string, { branch, defaultBranch }: Trunks): Compared | undefined {
  const trunk = defaultBranch && `refs/heads/${defaultBranch}`
  const current = branch ? `refs/heads/${branch}` : 'HEAD'
  if (ref === current) return trunk && trunk !== ref ? { from: trunk, to: ref } : undefined
  return ref === trunk ? { from: ref, to: current } : { from: current, to: ref }
}

/**
 * What two commits picked in the history compare: the lower row, which is
 * the older, with the upper one. A commit that is not among the rows is
 * taken to be further down.
 */
export function pickedComparison(
  a: string,
  b: string,
  range: boolean,
  rowIndex: ReadonlyMap<string, number>,
): Compared {
  const at = (hash: string) => rowIndex.get(hash) ?? Infinity
  const mode = range ? 'range' : 'direct'
  return at(a) <= at(b) ? { from: b, to: a, mode } : { from: a, to: b, mode }
}

/** Says what the file changes of a comparison are, given the mode that was asked for. */
export function explain(c: Pick<Comparison, 'mode'>, asked: CompareMode, from: string, to: string): string {
  if (c.mode === 'range') return `Everything changed from ${from} up to ${to}, both included.`
  if (c.mode === 'merge-base') return `What changed on ${to} since it diverged from ${from}.`
  if (asked === 'range') {
    return `${from} does not lead to ${to}, so there is no range between them: this is how the two differ.`
  }
  if (asked === 'merge-base') return `${from} and ${to} share no history: this is how the two differ.`
  return `How ${to} differs from ${from}.`
}
