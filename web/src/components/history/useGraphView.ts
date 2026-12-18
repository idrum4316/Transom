import { useEffect, useMemo } from 'react'
import type { GraphView } from '../../api/client'
import type { GraphScope, Refs } from '../../api/types'
import { useRefs } from '../../queries'
import { useRepoId } from '../../repoId'
import { pruneView, requestedView, toggled, updateView, useChosenView } from '../../state/graphView'

export interface GraphViewState {
  /** What the log asks the server for. */
  request: GraphView
  /** The scope in effect: the one chosen, else the repository's default. Undefined until refs load. */
  scope: GraphScope | undefined
  /** Local branches hidden from the graph. */
  hidden: ReadonlySet<string>
  /** Refs added to the scope, by full name. */
  shown: readonly string[]
  setScope: (scope: GraphScope) => void
  toggleHidden: (name: string) => void
  toggleShown: (ref: string) => void
}

/** Which refs the history graph follows in the open repository, and ways to change that. */
export function useGraphView(): GraphViewState {
  const repoId = useRepoId()
  const chosen = useChosenView(repoId)
  const refs = useRefs()
  const defaultScope = refs?.defaultScope

  // Forget branches and refs that are gone, once the refs say so.
  useEffect(() => {
    if (!refs) return
    const branches = new Set(refs.branches.map((b) => b.name))
    const known = new Set(graphRefs(refs).keys())
    updateView(repoId, (v) => pruneView(v, branches, known))
  }, [repoId, refs])

  return useMemo(
    () => ({
      request: requestedView(chosen),
      scope: chosen.scope ?? defaultScope,
      hidden: new Set(chosen.hide),
      shown: chosen.show,
      setScope: (scope) => updateView(repoId, (v) => ({ ...v, scope })),
      toggleHidden: (name) => updateView(repoId, (v) => ({ ...v, hide: toggled(v.hide, name) })),
      toggleShown: (ref) => updateView(repoId, (v) => ({ ...v, show: toggled(v.show, ref) })),
    }),
    [repoId, chosen, defaultScope],
  )
}

/** A ref the graph can be told to follow, named as the sidebar names it. */
export interface GraphRef {
  /** Full name, such as refs/remotes/origin/fix. */
  ref: string
  /** Short name, such as origin/fix. */
  name: string
  kind: 'branch' | 'remote' | 'tag'
  /** The commit it points at. */
  hash: string
}

/** Every branch, remote branch and tag, by full name. */
export function graphRefs(refs: Refs): Map<string, GraphRef> {
  const all = new Map<string, GraphRef>()
  const add = (r: GraphRef) => all.set(r.ref, r)
  for (const b of refs.branches) add({ ref: `refs/heads/${b.name}`, name: b.name, kind: 'branch', hash: b.hash })
  for (const rm of refs.remotes) {
    for (const b of rm.branches) add({ ref: `refs/remotes/${b.name}`, name: b.name, kind: 'remote', hash: b.hash })
  }
  for (const t of refs.tags) add({ ref: `refs/tags/${t.name}`, name: t.name, kind: 'tag', hash: t.hash })
  return all
}
