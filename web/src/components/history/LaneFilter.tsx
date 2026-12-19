import type { GraphScope } from '../../api/types'
import { Icon } from '../Icon'
import { Dropdown, type MenuEntry } from '../Menu'
import type { GraphViewState } from './useGraphView'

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
 * Which branches the graph follows: a scope, and how many of its refs are
 * hidden or added. Single refs are hidden and added with the eye beside
 * them in the sidebar; this only takes all of that back.
 */
export function LaneFilter({ view }: { view: GraphViewState }) {
  const { scope, changed } = view
  if (!scope) return null

  const parts = [
    changed.hidden.size > 0 && `${changed.hidden.size} hidden`,
    changed.added.size > 0 && `${changed.added.size} added`,
  ]
  const summary = parts.filter(Boolean).join(', ')

  return (
    <div className="flex items-center gap-1.5">
      <span className="mr-0.5 text-small text-muted">Show</span>
      <Dropdown
        align="end"
        trigger={
          <button
            className="lane"
            aria-label={`Branches in the graph: ${scopeLabels[scope]}`}
            title="Hide or add single branches with the eye beside them in the sidebar"
          >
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
      {summary && (
        <button
          className="lane"
          aria-label={`Clear ${summary}`}
          title="Clear what was hidden and added in the sidebar"
          onClick={view.reset}
        >
          {summary}
          <Icon name="x" size={12} className="text-muted" />
        </button>
      )}
    </div>
  )
}
