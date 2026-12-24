import type { Branch } from '../api/types'

type Tracking = Pick<Branch, 'upstream' | 'ahead' | 'behind' | 'gone'>

/** Whether a branch has an upstream, or one is configured that no longer exists. */
export function upstreamState(b: Tracking): 'none' | 'tracking' | 'gone' {
  if (!b.upstream) return 'none'
  return b.gone ? 'gone' : 'tracking'
}

/** A branch's upstream in words, for a tooltip: "Tracks origin/main, 2 ahead, 1 behind". */
export function describeUpstream(b: Tracking): string {
  switch (upstreamState(b)) {
    case 'none':
      return 'No upstream'
    case 'gone':
      return `Tracks ${b.upstream}, which no longer exists`
    case 'tracking': {
      const counts = [b.ahead > 0 && `${b.ahead} ahead`, b.behind > 0 && `${b.behind} behind`].filter(Boolean)
      return `Tracks ${b.upstream}, ${counts.join(', ') || 'up to date'}`
    }
  }
}

/**
 * The word or counts beside a branch. An icon next to them tells whether
 * there is an upstream, so "merged" can stand in for "gone" and "synced".
 */
export function branchMeta(b: Tracking & Pick<Branch, 'merged'>): { text: string; strong: boolean } {
  if (b.ahead > 0 || b.behind > 0) {
    const parts = [b.ahead > 0 && `↑${b.ahead}`, b.behind > 0 && `↓${b.behind}`].filter(Boolean)
    return { text: parts.join(' '), strong: true }
  }
  if (b.merged) return { text: 'merged', strong: false }
  const words = { none: 'local', tracking: 'synced', gone: 'gone' }
  return { text: words[upstreamState(b)], strong: false }
}
