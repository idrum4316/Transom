import { useEffect, useMemo } from 'react'
import type { GraphView } from '../../api/client'
import type { GraphScope, Refs } from '../../api/types'
import {
  canToggle,
  changedRefs,
  followedRefs,
  graphRefs,
  onlyRef,
  toggleRef,
  type ChangedRefs,
  type RefChoice,
} from '../../lib/followed'
import { useRefs } from '../../queries'
import { useRepoId } from '../../repoId'
import { pruneView, requestedView, updateView, useChosenView, type ChosenView } from '../../state/graphView'

export interface GraphViewState {
  /** What the log asks the server for. */
  request: GraphView
  /** The scope in effect: the one chosen, else the repository's default. Undefined until refs load. */
  scope: GraphScope | undefined
  /** The refs the graph follows, by full name; empty until refs load. */
  followed: ReadonlySet<string>
  /** The refs the scope follows that are hidden, and those added to it. */
  changed: ChangedRefs
  setScope: (scope: GraphScope) => void
  /** Puts a ref, by full name, into the graph or takes it out; does nothing when canToggle says no. */
  toggle: (ref: string) => void
  canToggle: (ref: string) => boolean
  /** Follows only this ref within the scope; does nothing under the current scope. */
  only: (ref: string) => void
  /** Follows what the scope follows, nothing hidden or added. */
  reset: () => void
}

const noChange: ChangedRefs = { hidden: new Set(), added: new Set() }

/** Which refs the history graph follows in the open repository, and ways to change that. */
export function useGraphView(): GraphViewState {
  const repoId = useRepoId()
  const chosen = useChosenView(repoId)
  const refs = useRefs()
  const scope = chosen.scope ?? refs?.defaultScope

  // Forget refs that are gone, once the refs say so.
  useEffect(() => {
    if (!refs) return
    const known = new Set(graphRefs(refs).keys())
    updateView(repoId, (v) => pruneView(v, known))
  }, [repoId, refs])

  return useMemo(() => {
    const followed = refs && scope ? followedRefs(scope, chosen, refs) : new Set<string>()
    // Applies a new choice of refs, if there is one.
    const choose = (pick: (scope: GraphScope, v: ChosenView, refs: Refs) => RefChoice | undefined) => {
      if (!refs || !scope) return
      updateView(repoId, (v) => {
        const next = pick(scope, v, refs)
        return next ? { ...v, hide: next.hide, show: next.show } : v
      })
    }
    return {
      request: requestedView(chosen),
      scope,
      followed,
      changed: refs && scope ? changedRefs(scope, chosen, refs) : noChange,
      setScope: (scope) => updateView(repoId, (v) => ({ ...v, scope })),
      toggle: (ref) => choose((scope, v, refs) => toggleRef(scope, v, refs, ref)),
      canToggle: (ref) => !!refs && !!scope && canToggle(scope, chosen, refs, followed, ref),
      only: (ref) => choose((scope, _, refs) => onlyRef(scope, refs, ref)),
      reset: () => updateView(repoId, (v) => (v.hide.length || v.show.length ? { ...v, hide: [], show: [] } : v)),
    }
  }, [repoId, chosen, refs, scope])
}
