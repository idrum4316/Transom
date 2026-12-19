import { useEffect, useMemo } from 'react'
import type { Commit } from '../../api/types'
import { useColorOf, useRecordCommitColors } from '../../lanes'
import { layoutGraph, type GraphCommit, type GraphLayout } from '../../lib/graph'
import { useLog, useRefs, useStatus } from '../../queries'
import { hiddenLabels, withoutLabels } from '../../state/graphView'
import type { NodeKind } from '../CommitGraph'
import type { GraphViewState } from './useGraphView'

/** Pseudo-hash of the uncommitted-changes row. */
export const WIP = 'wip'

export type Row = { kind: 'wip' } | { kind: 'commit'; commit: Commit }

export const rowHash = (r: Row) => (r.kind === 'wip' ? WIP : r.commit.hash)

export interface HistoryRows {
  log: ReturnType<typeof useLog>
  rows: Row[]
  /** Row index by commit hash, or WIP. */
  rowIndex: Map<string, number>
  /** The graph, or null while searching, when the rows are not a history. */
  layout: GraphLayout | null
  kinds: NodeKind[]
}

/** The history's rows: the log, the uncommitted-changes row, and the graph laid out over them. */
export function useHistoryRows(view: GraphViewState, q: string): HistoryRows {
  const { scope, hidden, shown } = view
  const status = useStatus()
  const refs = useRefs()
  const colorOf = useColorOf()
  const recordCommitColors = useRecordCommitColors()

  const log = useLog(view.request, q)
  const loaded = useMemo(() => log.data?.pages.flat() ?? [], [log.data])
  // Hidden branches lose their labels, and with them the colour they give their lane.
  const labels = useMemo(
    () => hiddenLabels(scope, hidden, shown, refs?.branches ?? []),
    [scope, hidden, shown, refs?.branches],
  )
  const commits = useMemo(() => withoutLabels(loaded, labels), [loaded, labels])
  const fileCount = status?.files.length ?? 0
  const head = status?.head ?? ''

  const { rows, rowIndex, layout, kinds } = useMemo(() => {
    const headLoaded = head !== '' && commits.some((c) => c.hash === head)
    const showWip = fileCount > 0 && !q && (headLoaded || (head === '' && commits.length === 0))
    const rows: Row[] = commits.map((commit) => ({ kind: 'commit', commit }))
    if (showWip) rows.unshift({ kind: 'wip' })

    const rowIndex = new Map<string, number>()
    rows.forEach((r, i) => rowIndex.set(rowHash(r), i))
    if (q) return { rows, rowIndex, layout: null, kinds: [] as NodeKind[] }

    const graph: GraphCommit[] = rows.map((r) =>
      r.kind === 'wip' ? { hash: WIP, parents: head ? [head] : [] } : r.commit,
    )
    const byHash = new Map(commits.map((c) => [c.hash, c]))
    const defaultBranch = refs?.branches.find((b) => b.name === refs.defaultBranch)
    // Column 0 is kept for the trunk only when the graph follows it.
    const trunkShown =
      defaultBranch &&
      (shown.includes(`refs/heads/${defaultBranch.name}`) ||
        (scope === 'current' ? defaultBranch.name === status?.branch : !hidden.has(defaultBranch.name)))
    const layout = layoutGraph(graph, {
      trunk: trunkShown ? defaultBranch.hash : undefined,
      dashedFrom: WIP,
      fallbackColor: (col) => `var(--l${col % 8})`,
      colorFor: (hash) => {
        if (hash === WIP) return status?.branch ? colorOf(status.branch) : undefined
        const branchRefs = byHash.get(hash)?.refs?.filter((r) => r.type !== 'tag')
        if (!branchRefs?.length) return undefined
        const pick =
          branchRefs.find((r) => r.current) ?? branchRefs.find((r) => r.type === 'head') ?? branchRefs[0]
        return colorOf(pick.name)
      },
    })
    const kinds: NodeKind[] = rows.map((r) =>
      r.kind === 'wip' ? 'wip' : r.commit.head ? 'head' : r.commit.parents.length > 1 ? 'merge' : 'commit',
    )
    return { rows, rowIndex, layout, kinds }
  }, [commits, fileCount, head, q, refs, scope, hidden, shown, colorOf, status?.branch])

  // Other screens show a commit in the colour of the lane it sits on here.
  useEffect(() => {
    if (!layout) return
    recordCommitColors(
      rows.flatMap((r, i) => (r.kind === 'commit' ? [[r.commit.hash, layout.nodes[i].color] as const] : [])),
    )
  }, [layout, rows, recordCommitColors])

  return { log, rows, rowIndex, layout, kinds }
}
