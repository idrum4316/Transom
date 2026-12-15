import { useColorOf } from '../../lanes'
import { sortBranches } from '../../lib/colors'
import { leafName } from '../../lib/format'
import { useRefs, useStatus } from '../../queries'
import { useRepo } from '../../repo'
import { Dropdown, type MenuEntry } from '../Menu'

const LANE_CHIPS = 6

/** Toggles for which local branches the graph follows. */
export function LaneFilter() {
  const { hidden, toggleBranch } = useRepo()
  const refs = useRefs()
  const status = useStatus()
  const colorOf = useColorOf()
  if (!refs || refs.branches.length < 2) return null

  // The default and current branches come first; the rest by recent activity.
  const ordered = sortBranches(refs.branches, refs.defaultBranch).sort((a, b) => {
    const rank = (n: string) => (n === refs.defaultBranch ? 0 : n === status?.branch ? 1 : 2)
    return rank(a.name) - rank(b.name) || b.date - a.date
  })
  const chips = ordered.slice(0, LANE_CHIPS)
  const rest = ordered.slice(LANE_CHIPS)
  const visible = refs.branches.filter((b) => !hidden.has(b.name)).length
  // Hiding the last visible branch would leave nothing to draw.
  const toggle = (name: string) => (hidden.has(name) || visible > 1) && toggleBranch(name)

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-0.5 text-small text-muted">Show</span>
      {chips.map((b) => (
        <button
          key={b.name}
          className="lane"
          aria-pressed={!hidden.has(b.name)}
          title={b.name}
          style={b.current && !hidden.has(b.name) ? { borderColor: 'var(--muted)' } : undefined}
          onClick={() => toggle(b.name)}
        >
          <span className="dot" style={{ background: colorOf(b.name) }} />
          {leafName(b.name)}
        </button>
      ))}
      {rest.length > 0 && (
        <Dropdown
          align="end"
          trigger={
            <button className="lane" aria-label="More branches">
              +{rest.length}
            </button>
          }
          entries={() =>
            rest.map(
              (b): MenuEntry => ({
                label: b.name,
                checked: !hidden.has(b.name),
                onSelect: () => toggle(b.name),
              }),
            )
          }
        />
      )}
    </div>
  )
}
