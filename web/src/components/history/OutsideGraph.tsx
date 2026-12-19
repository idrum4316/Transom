import { graphRefs, type GraphRef } from '../../lib/followed'
import { useRefs } from '../../queries'
import type { GraphViewState } from './useGraphView'

const kindOrder: GraphRef['kind'][] = ['branch', 'remote', 'tag']

/**
 * Says that the selected commit is not in the history the graph follows,
 * and offers to add a branch or tag that points at it, or every branch.
 */
export function OutsideGraph({ rev, view }: { rev: string; view: GraphViewState }) {
  const refs = useRefs()
  if (!refs) return null

  // A local branch first, then a remote branch, then a tag.
  const pointing = [...graphRefs(refs).values()]
    .filter((r) => r.hash === rev)
    .sort((a, b) => kindOrder.indexOf(a.kind) - kindOrder.indexOf(b.kind))[0]
  const add = () => {
    if (pointing && !view.followed.has(pointing.ref)) view.toggle(pointing.ref)
  }
  const unreachable = view.scope === 'all' && view.changed.hidden.size === 0

  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 text-small text-muted">
      <span className="mr-auto">
        {pointing ? (
          <>
            <span className="mono text-label text-text">{pointing.name}</span> is not in the graph.
          </>
        ) : unreachable ? (
          'This commit is not on any branch or tag.'
        ) : (
          'This commit is not in the graph.'
        )}
      </span>
      {pointing && (
        <button className="lane text-text" onClick={add}>
          Show {pointing.kind === 'tag' ? 'tag' : 'branch'}
        </button>
      )}
      {view.scope !== 'all' && (
        <button className="lane text-text" onClick={() => view.setScope('all')}>
          Show all branches
        </button>
      )}
    </div>
  )
}
