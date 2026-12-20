import type { Branch } from '../api/types'

/** An entry in the list of local branches: one branch, or the branches that share a prefix. */
export type BranchEntry = { branch: Branch } | { prefix: string; branches: Branch[] }

/** The part of a branch name before its first slash, if it has one. */
export function branchPrefix(name: string): string | undefined {
  const slash = name.indexOf('/')
  return slash > 0 ? name.slice(0, slash) : undefined
}

/**
 * Puts branches that share a first "prefix/" into one group, which stands where
 * the first of them stood; their order within it is kept. A prefix that only one
 * branch has stays a plain branch, as does the default branch, which leads the list.
 */
export function groupBranches(branches: Branch[], defaultBranch: string): BranchEntry[] {
  const prefixOf = (b: Branch) => (b.name === defaultBranch ? undefined : branchPrefix(b.name))
  const counts = new Map<string, number>()
  for (const b of branches) {
    const p = prefixOf(b)
    if (p) counts.set(p, (counts.get(p) ?? 0) + 1)
  }
  const entries: BranchEntry[] = []
  const groups = new Map<string, Branch[]>()
  for (const b of branches) {
    const p = prefixOf(b)
    if (!p || counts.get(p)! < 2) {
      entries.push({ branch: b })
      continue
    }
    let group = groups.get(p)
    if (!group) {
      group = []
      groups.set(p, group)
      entries.push({ prefix: p, branches: group })
    }
    group.push(b)
  }
  return entries
}

/** The branches an entry stands for. */
export const entryBranches = (e: BranchEntry): Branch[] => ('branch' in e ? [e.branch] : e.branches)
