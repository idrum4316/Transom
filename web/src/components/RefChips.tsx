import type { Ref } from '../api/types'
import { tint, type ColorOf } from '../lib/colors'
import { Icon } from './Icon'

const MAX_CHIPS = 4

interface Props {
  refs?: Ref[]
  isHead?: boolean
  headColor: string
  colorOf: ColorOf
  remotes: string[]
}

/**
 * Branch, remote and tag labels of a commit. A remote branch sitting on the
 * same commit as its local branch is shortened to just the remote's name.
 */
export function RefChips({ refs = [], isHead, headColor, colorOf, remotes }: Props) {
  const heads = refs.filter((r) => r.type === 'head')
  const chips = []

  if (isHead) {
    chips.push(
      <span key="HEAD" className="ref" style={{ background: headColor, color: 'var(--onl)' }}>
        HEAD
      </span>,
    )
  }
  for (const r of heads) {
    const c = colorOf(r.name)
    chips.push(
      <span
        key={`h:${r.name}`}
        className="ref"
        title={r.name}
        style={{ color: c, background: tint(c, 16), boxShadow: `inset 0 0 0 1px ${tint(c, 40)}` }}
      >
        <span>{r.name}</span>
      </span>,
    )
  }
  for (const r of refs) {
    if (r.type !== 'remote') continue
    const c = colorOf(r.name)
    const remote = remotes.find((name) => r.name.startsWith(name + '/'))
    const mirrorsLocal = remote !== undefined && heads.some((h) => r.name === `${remote}/${h.name}`)
    chips.push(
      <span
        key={`r:${r.name}`}
        className="ref"
        title={r.name}
        style={{ color: c, boxShadow: `inset 0 0 0 1px ${tint(c, 30)}` }}
      >
        <Icon name="cloud" />
        <span>{mirrorsLocal ? remote : r.name}</span>
      </span>,
    )
  }
  for (const r of refs) {
    if (r.type !== 'tag') continue
    chips.push(
      <span
        key={`t:${r.name}`}
        className="ref"
        title={r.name}
        style={{ color: 'var(--text)', background: 'var(--chip)' }}
      >
        <Icon name="tag" />
        <span>{r.name}</span>
      </span>,
    )
  }

  if (chips.length <= MAX_CHIPS) return <>{chips}</>
  return (
    <>
      {chips.slice(0, MAX_CHIPS)}
      <span className="cnt" title={refs.map((r) => r.name).join('\n')}>
        +{chips.length - MAX_CHIPS}
      </span>
    </>
  )
}
