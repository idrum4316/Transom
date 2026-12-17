import { useRefs } from '../../queries'
import { graphRefs, type GraphRef, type GraphViewState } from './useGraphView'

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
    if (!pointing) return
    // Hiding counts in every scope but the current branch's.
    const unhide = pointing.kind === 'branch' && view.scope !== 'current' && view.hidden.has(pointing.name)
    if (unhide) view.toggleHidden(pointing.name)
    else if (!view.shown.includes(pointing.ref)) view.toggleShown(pointing.ref)
  }
  const unreachable = view.scope === 'all' && view.hidden.size === 0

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
