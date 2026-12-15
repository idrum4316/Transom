import type { RepoState } from '../api/types'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

function monthDay(d: Date, now: Date): string {
  const label = `${MONTHS[d.getMonth()]} ${d.getDate()}`
  return d.getFullYear() === now.getFullYear() ? label : `${label}, ${d.getFullYear()}`
}

/** "12 min ago", "3 hr ago", "Yesterday", "Dec 9", "Nov 21, 2024". */
export function relativeDate(unix: number, now = new Date()): string {
  if (!unix) return ''
  const d = new Date(unix * 1000)
  const secs = Math.round((now.getTime() - d.getTime()) / 1000)
  if (secs < 60) return 'just now'
  if (secs < 3600) return `${Math.floor(secs / 60)} min ago`
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000)
  if (days <= 0 || secs < 6 * 3600) return `${Math.floor(secs / 3600)} hr ago`
  if (days === 1) return 'Yesterday'
  return monthDay(d, now)
}

/** Compact age for tight spaces: "5m", "3h", "2d", "6w", "Dec 9". */
export function shortAge(unix: number, now = new Date()): string {
  if (!unix) return ''
  const secs = Math.max(0, Math.round((now.getTime() - unix * 1000) / 1000))
  if (secs < 3600) return `${Math.max(1, Math.floor(secs / 60))}m`
  if (secs < 86_400) return `${Math.floor(secs / 3600)}h`
  if (secs < 14 * 86_400) return `${Math.floor(secs / 86_400)}d`
  if (secs < 70 * 86_400) return `${Math.floor(secs / (7 * 86_400))}w`
  return monthDay(new Date(unix * 1000), now)
}

/** "Dec 9" or "Nov 21, 2024". */
export function shortDate(unix: number, now = new Date()): string {
  return unix ? monthDay(new Date(unix * 1000), now) : ''
}

/** "Today, 1:12 PM", "Yesterday, 4:00 PM", "Dec 9, 2026, 3:00 PM". */
export function fullDate(unix: number, now = new Date()): string {
  if (!unix) return ''
  const d = new Date(unix * 1000)
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000)
  if (days === 0) return `Today, ${time}`
  if (days === 1) return `Yesterday, ${time}`
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}, ${time}`
}

/** Up to two initials for an avatar. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  const first = [...words[0]][0] ?? ''
  const last = words.length > 1 ? ([...words[words.length - 1]][0] ?? '') : ''
  return (first + last).toUpperCase()
}

export const shortHash = (hash: string) => hash.slice(0, 7)

/** Splits "src/checkout/Step.tsx" into ["src/checkout/", "Step.tsx"]. */
export function splitPath(path: string): [dir: string, name: string] {
  const i = path.lastIndexOf('/')
  return i < 0 ? ['', path] : [path.slice(0, i + 1), path.slice(i + 1)]
}

/** Last path segment of a branch name: "feature/checkout-v2" → "checkout-v2". */
export function leafName(branch: string): string {
  return branch.slice(branch.lastIndexOf('/') + 1)
}

const STATE_LABELS: Record<Exclude<RepoState, ''>, string> = {
  merge: 'Merge in progress',
  rebase: 'Rebase in progress',
  'cherry-pick': 'Cherry-pick in progress',
  revert: 'Revert in progress',
  bisect: 'Bisect in progress',
}

/** "Merge in progress" for an operation git has stopped in the middle of. */
export function stateLabel(state: Exclude<RepoState, ''>): string {
  return STATE_LABELS[state] ?? state
}

export function plural(n: number, one: string, many = one + 's'): string {
  return `${n} ${n === 1 ? one : many}`
}

/**
 * How many of five squares to fill for a change of this size, split between
 * additions and deletions. Any non-zero side gets at least one square.
 */
export function diffBars(additions: number, deletions: number): { add: number; del: number } {
  const total = additions + deletions
  if (total === 0) return { add: 0, del: 0 }
  const filled = total >= 50 ? 5 : total >= 20 ? 4 : total >= 10 ? 3 : total >= 4 ? 2 : 1
  if (deletions === 0) return { add: filled, del: 0 }
  if (additions === 0) return { add: 0, del: filled }
  if (filled === 1) return additions >= deletions ? { add: 1, del: 0 } : { add: 0, del: 1 }
  const del = Math.min(filled - 1, Math.max(1, Math.round((deletions / total) * filled)))
  return { add: filled - del, del }
}

const TRAILER = /^[\w-]+: \S/
const STRUCTURED = /^(\s|[-*+>#|]|\d+[.)]\s)/

/**
 * Undoes the hard wrapping of a commit message body so prose fills whatever
 * width it is shown at. Lists, indented blocks and trailers keep their lines.
 */
export function reflow(body: string): string {
  return body
    .split(/\n{2,}/)
    .map((paragraph) => {
      const lines = paragraph.split('\n')
      const keep = lines.some((l) => STRUCTURED.test(l)) || lines.every((l) => TRAILER.test(l))
      return keep ? paragraph : lines.join(' ')
    })
    .join('\n\n')
}
