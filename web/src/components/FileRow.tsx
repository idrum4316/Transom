import type { ChangeKind } from '../api/types'
import { diffBars, splitPath } from '../lib/format'
import { Icon } from './Icon'

/**
 * Directory in muted type, file name in full strength. When space runs out
 * the directory gives way first and loses its beginning, so the file name and
 * the folders nearest to it stay readable.
 */
export function FilePath({ path, oldPath }: { path: string; oldPath?: string }) {
  const [dir, name] = splitPath(path)
  return (
    <span className="flex min-w-0" title={oldPath ? `${oldPath} → ${path}` : path}>
      {dir && (
        // Right-to-left overflow puts the ellipsis at the start; <bdi> keeps
        // the path itself reading left to right.
        <span className="truncate font-normal text-muted" style={{ flexShrink: 1000, direction: 'rtl' }}>
          <bdi>{dir}</bdi>
        </span>
      )}
      <span className="max-w-full flex-none truncate">{name}</span>
    </span>
  )
}

const kindLabel: Partial<Record<ChangeKind, string>> = {
  added: 'new',
  deleted: 'deleted',
  renamed: 'renamed',
  copied: 'copied',
  untracked: 'new',
  typechange: 'type',
}

/** A small label for anything other than a plain modification. */
export function KindChip({ kind, conflict }: { kind?: ChangeKind; conflict?: boolean }) {
  const label = conflict ? 'conflict' : kind && kindLabel[kind]
  if (!label) return null
  const color = conflict || kind === 'deleted' ? 'var(--del)' : kind === 'renamed' || kind === 'copied' ? 'var(--muted)' : 'var(--add)'
  return (
    <span
      className="ref"
      style={{
        height: 18,
        fontSize: 10.5,
        color,
        background: `color-mix(in srgb, ${color} 14%, transparent)`,
      }}
    >
      {label}
    </span>
  )
}

/** Five squares showing the size and balance of a change. */
export function DiffBars({ additions, deletions }: { additions: number; deletions: number }) {
  const { add, del } = diffBars(additions, deletions)
  return (
    <span className="bars" aria-hidden="true">
      {Array.from({ length: 5 }, (_, i) => (
        <i key={i} style={{ background: i < add ? 'var(--add)' : i < add + del ? 'var(--del)' : 'var(--chip)' }} />
      ))}
    </span>
  )
}

/** "+48 −6", leaving out a side that is zero. */
export function Counts({ additions, deletions, binary }: { additions: number; deletions: number; binary?: boolean }) {
  if (binary) return <>binary</>
  const parts = []
  if (additions > 0) parts.push(`+${additions}`)
  if (deletions > 0) parts.push(`−${deletions}`)
  return <>{parts.join(' ') || '0'}</>
}

export function FileIcon() {
  return <Icon name="file" size={14} className="text-muted" />
}
