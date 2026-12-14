import type { Branch } from '../api/types'

/** Number of lane colours defined in styles.css (--l0 … --l7). */
export const LANE_COUNT = 8

export const laneColor = (i: number) => `var(--l${((i % LANE_COUNT) + LANE_COUNT) % LANE_COUNT})`

/** A translucent wash of a lane colour, used to mark that lane's territory. */
export const tint = (color: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`

function hashName(name: string): number {
  let h = 0
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0
  return Math.abs(h)
}

export type ColorOf = (branch: string) => string

/** Local branches in display order: the default branch first, then by name. */
export function sortBranches(branches: Branch[], defaultBranch: string): Branch[] {
  return [...branches].sort((a, b) => {
    if (a.name === defaultBranch) return -1
    if (b.name === defaultBranch) return 1
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  })
}

/**
 * Gives every branch a lane colour. Local branches take colours in display
 * order so neighbours differ; a remote branch shares the colour of the local
 * branch it mirrors; anything else gets a stable colour from its name.
 */
export function branchColors(branches: Branch[], defaultBranch: string, remotes: string[]): ColorOf {
  const index = new Map<string, number>()
  sortBranches(branches, defaultBranch).forEach((b, i) => index.set(b.name, i))
  return (name: string) => {
    let i = index.get(name)
    if (i === undefined) {
      for (const remote of remotes) {
        if (name.startsWith(remote + '/')) {
          name = name.slice(remote.length + 1)
          i = index.get(name)
          break
        }
      }
    }
    return laneColor(i ?? hashName(name))
  }
}
