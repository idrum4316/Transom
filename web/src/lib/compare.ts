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

/**
 * What picking a commit does: selects it alone, compares it with the one
 * selected, or takes in the range between them.
 */
export type PickKind = 'only' | 'compare' | 'range'

/** The commits selected in the history: one, or two that are compared. */
export interface Selection {
  commit: string
  /** The second one. */
  vs?: string
  /** Whether the commits between the two are taken in. */
  range?: boolean
}

/** The selection after a commit is picked. */
export function pickCommit({ commit, vs }: Selection, hash: string, pick: PickKind): Selection {
  if (pick === 'only' || !commit) return { commit: hash }
  // Picking either of the two again leaves one selected.
  if (hash === commit || (pick === 'compare' && hash === vs)) return { commit }
  return { commit, vs: hash, range: pick === 'range' }
}

/** Whether a menu opened on a commit leaves the selection as it is: it is part of what is compared. */
export function keepsComparison({ commit, vs }: Selection, within: ReadonlySet<string>, hash: string): boolean {
  return vs !== undefined && (hash === commit || hash === vs || within.has(hash))
}

/**
 * The commits of a range that are among those loaded, given in the history's
 * order, children before parents: what leads to `to` but not to `base`. The
 * server lists only the newest of a long range.
 */
export function loadedRange(
  commits: Iterable<{ hash: string; parents: string[] }>,
  { base, to }: { base: string; to: string },
): Set<string> {
  const reached = new Set([to])
  const excluded = new Set([base])
  const range = new Set<string>()
  for (const { hash, parents } of commits) {
    if (excluded.has(hash)) for (const p of parents) excluded.add(p)
    else if (reached.has(hash)) {
      range.add(hash)
      for (const p of parents) reached.add(p)
    }
  }
  return range
}

/** The id of the empty tree, in SHA-1 and SHA-256 repositories. */
const EMPTY_TREES = [
  '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321',
]

/** What the old side of a comparison's file changes is. */
export function baseName(c: { mode: CompareMode; base: string; from: string }, fromName: string): string {
  if (EMPTY_TREES.includes(c.base)) return 'nothing'
  if (c.mode === 'range') return `parent of ${fromName}`
  return c.base === c.from ? fromName : `${shortHash(c.base)}, where they diverged`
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
