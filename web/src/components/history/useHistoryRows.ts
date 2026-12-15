import { useEffect, useMemo } from 'react'
import type { Commit } from '../../api/types'
import { useColorOf, useRecordCommitColors } from '../../lanes'
import { layoutGraph, type GraphCommit, type GraphLayout } from '../../lib/graph'
import { useLog, useRefs, useStatus } from '../../queries'
import { useRepo } from '../../repo'
import type { NodeKind } from '../CommitGraph'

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

/**
 * The log refs for the branches the graph follows: all refs when every
 * branch is shown, otherwise only the chosen branches and the remote
 * branches they track.
 */
export function useRefFilter(): string[] {
  const { hidden } = useRepo()
  const refs = useRefs()
  return useMemo(() => {
    if (!refs || hidden.size === 0) return []
    return refs.branches
      .filter((b) => !hidden.has(b.name))
      .flatMap((b) => [`refs/heads/${b.name}`, ...(b.upstream && !b.gone ? [`refs/remotes/${b.upstream}`] : [])])
  }, [refs, hidden])
}

/** The history's rows: the log, the uncommitted-changes row, and the graph laid out over them. */
export function useHistoryRows(refFilter: string[], q: string): HistoryRows {
  const { hidden } = useRepo()
  const status = useStatus()
  const refs = useRefs()
  const colorOf = useColorOf()
  const recordCommitColors = useRecordCommitColors()

  const log = useLog(refFilter, q)
  const commits = useMemo(() => log.data?.pages.flat() ?? [], [log.data])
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
    const layout = layoutGraph(graph, {
      trunk: defaultBranch && !hidden.has(defaultBranch.name) ? defaultBranch.hash : undefined,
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
  }, [commits, fileCount, head, q, refs, hidden, colorOf, status?.branch])

  // Other screens show a commit in the colour of the lane it sits on here.
  useEffect(() => {
    if (!layout) return
    recordCommitColors(
      rows.flatMap((r, i) => (r.kind === 'commit' ? [[r.commit.hash, layout.nodes[i].color] as const] : [])),
    )
  }, [layout, rows, recordCommitColors])

  return { log, rows, rowIndex, layout, kinds }
}
