import type { GraphScope } from '../../api/types'
import { useColorOf } from '../../lanes'
import { sortBranches } from '../../lib/colors'
import { leafName } from '../../lib/format'
import { useRefs, useStatus } from '../../queries'
import { Icon } from '../Icon'
import { Dropdown, type MenuEntry } from '../Menu'
import { graphRefs, type GraphViewState } from './useGraphView'

const LANE_CHIPS = 6

export const scopeLabels: Record<GraphScope, string> = {
  all: 'All branches',
  local: 'Local branches',
  current: 'Current branch',
}

const scopeHints: Record<GraphScope, string> = {
  all: 'and tags',
  local: 'and their remotes',
  current: 'and its remote',
}

/**
 * Which branches the graph follows: a scope, then toggles for the local
 * branches within it and the refs added to it.
 */
export function LaneFilter({ view }: { view: GraphViewState }) {
  const { scope, hidden, toggleHidden } = view
  const refs = useRefs()
  const status = useStatus()
  const colorOf = useColorOf()
  if (!refs || !scope) return null

  // The default and current branches come first; the rest by recent activity.
  const ordered =
    scope === 'current' || refs.branches.length < 2
      ? []
      : sortBranches(refs.branches, refs.defaultBranch).sort((a, b) => {
          const rank = (n: string) => (n === refs.defaultBranch ? 0 : n === status?.branch ? 1 : 2)
          return rank(a.name) - rank(b.name) || b.date - a.date
        })
  const chips = ordered.slice(0, LANE_CHIPS)
  const rest = ordered.slice(LANE_CHIPS)
  const visible = refs.branches.filter((b) => !hidden.has(b.name)).length
  // Hiding the last visible branch would leave nothing to draw.
  const toggle = (name: string) => (hidden.has(name) || visible > 1) && toggleHidden(name)

  // Refs added to the scope that still exist.
  const known = graphRefs(refs)
  const added = view.shown.flatMap((ref) => known.get(ref) ?? [])

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-0.5 text-small text-muted">Show</span>
      <Dropdown
        align="end"
        trigger={
          <button className="lane" aria-label={`Branches in the graph: ${scopeLabels[scope]}`}>
            {scopeLabels[scope]}
            <Icon name="chevron-down" size={12} className="text-muted" />
          </button>
        }
        entries={() =>
          (Object.keys(scopeLabels) as GraphScope[]).map(
            (s): MenuEntry => ({
              label: scopeLabels[s],
              hint: scopeHints[s],
              checked: s === scope,
              radio: true,
              onSelect: () => view.setScope(s),
            }),
          )
        }
      />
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
      {added.map((r) => (
        <button
          key={r.ref}
          className="lane"
          title={`${r.name}\nClick to take it out of the graph`}
          onClick={() => view.toggleShown(r.ref)}
        >
          {r.kind === 'tag' ? (
            <Icon name="tag" size={12} className="text-muted" />
          ) : (
            <span className="dot" style={{ background: colorOf(r.name) }} />
          )}
          {r.name}
          <Icon name="x" size={12} className="text-muted" />
        </button>
      ))}
    </div>
  )
}
