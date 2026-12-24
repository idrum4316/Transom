import { memo, type MouseEvent } from 'react'
import type { Commit } from '../../api/types'
import { tint, type ColorOf } from '../../lib/colors'
import { initials, plural, relativeDate, shortHash } from '../../lib/format'
import { RefChips } from '../RefChips'
import { WIP } from './useHistoryRows'

/**
 * What picking a commit does: selects it alone, compares it with the one
 * selected, or takes in the range between them.
 */
export type Pick = 'only' | 'compare' | 'range'

/** As in any list: Ctrl or ⌘ adds a second one, Shift extends to it. */
const pickOf = (e: MouseEvent): Pick => (e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'compare' : 'only')

interface CommitRowProps {
  commit: Commit
  selected: boolean
  /** Within the range selected. */
  within: boolean
  color: string
  colorOf: ColorOf
  headColor: string
  remotes: string[]
  flat: boolean
  onSelect: (hash: string, pick: Pick) => void
}

export const CommitRow = memo(function CommitRow(p: CommitRowProps) {
  const { commit: c, selected } = p
  const merge = c.parents.length > 1
  const bg = selected || p.within ? { background: tint(p.color, selected ? 13 : 7) } : undefined
  const dim = selected ? undefined : 'text-muted'
  return (
    <tr className="row" data-hash={c.hash} aria-selected={selected || p.within} onClick={(e) => p.onSelect(c.hash, pickOf(e))}>
      <td style={{ padding: 0, ...bg }}>
        {p.flat && <span className="dot mx-auto block" style={{ background: 'var(--chip)' }} />}
      </td>
      <td style={bg}>
        <div className="d">
          <RefChips
            refs={c.refs}
            isHead={c.head}
            headColor={p.headColor}
            colorOf={p.colorOf}
            remotes={p.remotes}
          />
          <span className={`msg${selected ? ' font-medium' : ''}${merge && !selected ? ' text-muted' : ''}`}>
            {c.subject}
          </span>
        </div>
      </td>
      <td style={bg}>
        <div className="au" style={selected ? { color: 'var(--text)' } : undefined} title={c.email}>
          <span className="av">{initials(c.author)}</span>
          <span>{c.author}</span>
        </div>
      </td>
      <td style={bg}>
        <div className={`tabular-nums ${dim ?? ''}`}>{relativeDate(c.date)}</div>
      </td>
      <td style={bg}>
        <div className={`mono ${dim ?? ''}`}>{shortHash(c.hash)}</div>
      </td>
    </tr>
  )
})

export function WipRow({ files, selected, color, onSelect }: { files: number; selected: boolean; color: string; onSelect: () => void }) {
  const bg = selected ? { background: tint(color, 13) } : undefined
  return (
    <tr className="row" data-hash={WIP} aria-selected={selected} onClick={onSelect}>
      <td style={{ padding: 0, ...bg }} />
      <td style={bg}>
        <div className="d">
          <span className="msg text-muted italic">Uncommitted changes</span>
          <span className="cnt">{plural(files, 'file')}</span>
        </div>
      </td>
      <td style={bg}>
        <div className="au">
          <span className="av">You</span>
          <span>You</span>
        </div>
      </td>
      <td style={bg}>
        <div className="text-muted">now</div>
      </td>
      <td style={bg}>
        <div className="mono text-muted">—</div>
      </td>
    </tr>
  )
}
