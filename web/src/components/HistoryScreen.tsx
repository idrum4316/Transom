import { useCallback, useEffect, useMemo } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useCommitColors, useHeadColor } from '../lanes'
import { loadedRange, pickCommit, pickedComparison, type PickKind, type Selection } from '../lib/compare'
import { plural } from '../lib/format'
import { useComparison, useInGraph, useStatus } from '../queries'
import { useRepoLinks } from '../repo'
import { useRepoId } from '../repoId'
import { CommitDetails, WorkingCopySummary } from './CommitDetails'
import { ComparisonDetails } from './ComparisonDetails'
import { CommitTable } from './history/CommitTable'
import { rememberVisit } from './history/lastSearch'
import { LaneFilter } from './history/LaneFilter'
import { OutsideGraph } from './history/OutsideGraph'
import { useGraphView } from './history/useGraphView'
import { rowHash, useHistoryRows, WIP } from './history/useHistoryRows'
import { Icon } from './Icon'
import { Sidebar } from './Sidebar'

const NONE: ReadonlySet<string> = new Set()

export function HistoryScreen() {
  const status = useStatus()
  const headColor = useHeadColor()
  const commitColors = useCommitColors()
  const links = useRepoLinks()
  const repoId = useRepoId()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const q = params.get('q') ?? ''
  const selectedParam = params.get('commit')

  const view = useGraphView()
  const history = useHistoryRows(view, q)
  const { log, rows, rowIndex, layout } = history
  const fileCount = status?.files.length ?? 0
  const head = status?.head ?? ''

  // With nothing chosen, show HEAD — or the best match while searching.
  const firstRow = rows[0] ? rowHash(rows[0]) : ''
  const selected = selectedParam ?? (q ? firstRow : head || firstRow)
  const selectedRow = rowIndex.get(selected)

  // A selected commit that is not loaded may be further down, or not in the
  // graph at all; ask which before paging towards it. The uncommitted
  // changes show once HEAD is loaded, so ask about HEAD for those.
  const target = selected === WIP ? head : selected
  const inGraph = useInGraph(target, view.request, !q && !!target && selectedRow === undefined && log.isSuccess)
  const selectedColor =
    selectedRow !== undefined && layout ? layout.nodes[selectedRow].color : (commitColors.get(selected) ?? headColor)

  // So that a diff opened from here can come back to this search.
  const chosen = selectedParam !== null
  useEffect(() => rememberVisit(repoId, { q, selected, chosen, head }), [repoId, q, selected, chosen, head])

  // A second commit picked with Ctrl or Shift is compared with the selected one.
  const vsParam = params.get('vs') ?? undefined
  const vs = selected && selected !== WIP && vsParam !== selected ? vsParam : undefined
  const range = params.get('range') === '1'
  // Which of the two is older shows once the rows are there.
  const ready = !log.isPending && !log.isPlaceholderData
  const compared = useMemo(
    () => (vs && ready ? pickedComparison(selected, vs, range, rowIndex) : undefined),
    [vs, ready, selected, range, rowIndex],
  )
  const comparison = useComparison(compared)
  const inRange = comparison.data?.mode === 'range' && !comparison.isPlaceholderData ? comparison.data : undefined
  const within = useMemo(() => {
    if (!compared || !inRange) return NONE
    const listed = new Set(inRange.aheadCommits.map((c) => c.hash))
    // Search results are not a history to follow, so there the list has to do.
    if (listed.size === inRange.ahead || !layout) return listed
    const loaded = loadedRange(
      rows.flatMap((r) => (r.kind === 'commit' ? [r.commit] : [])),
      inRange,
    )
    return new Set([...listed, ...loaded])
  }, [compared, inRange, rows, layout])

  const setSelection = useCallback(
    ({ commit, vs, range }: Selection) => {
      const next = new URLSearchParams(params)
      next.delete('vs')
      next.delete('range')
      next.set('commit', commit)
      if (vs) next.set('vs', vs)
      if (vs && range) next.set('range', '1')
      navigate({ search: next.toString() }, { replace: true })
    },
    [navigate, params],
  )
  const select = useCallback(
    (hash: string, pick: PickKind) => {
      // The uncommitted changes are no commit to compare.
      const commit = selected === WIP ? '' : selected
      if (hash === WIP && pick !== 'only' && commit) return
      setSelection(pickCommit({ commit, vs }, hash, pick))
    },
    [setSelection, selected, vs],
  )
  const compare = useCallback((commit: string, vs: string) => setSelection({ commit, vs }), [setSelection])

  const loading = log.isPending
  const empty = !loading && rows.length === 0

  return (
    <>
      <Sidebar selected={selected} view={view} />

      <div className="flex min-w-0 flex-1 flex-col md:flex-row">
        <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-panel">
          <div className="flex flex-wrap items-center gap-2.5 border-b border-line px-4 py-2.5">
            <div className="flex gap-0.5">
              <Link className="tab" to={links.history()} aria-current="page">
                History
              </Link>
              <Link className="tab" to={links.changes()}>
                Changes
                {fileCount > 0 && <span className="cnt">{fileCount}</span>}
              </Link>
              <Link className="tab" to={links.compare()}>
                Compare
              </Link>
            </div>
            <div className="flex-[1_1_10px]" />
            {q ? (
              <div className="flex items-center gap-2 text-small text-muted">
                {log.isFetching ? 'Searching…' : `${plural(rows.length, 'commit')} matching “${q}”`}
                <Link className="lane text-text no-underline" to={links.history()}>
                  <Icon name="x" size={12} />
                  Clear
                </Link>
              </div>
            ) : (
              <LaneFilter view={view} />
            )}
          </div>
          {inGraph === false && chosen && selected !== WIP && <OutsideGraph rev={selected} view={view} />}

          <CommitTable
            history={history}
            selected={selected}
            vs={vs}
            within={within}
            inGraph={inGraph}
            onSelect={select}
            onCompare={compare}
            scrollKey={[repoId, q, JSON.stringify(view.request)].join('\n')}
            fileCount={fileCount}
          >
            {log.isFetchingNextPage && <p className="m-0 px-4 py-3 text-small text-muted">Loading older commits…</p>}
            {loading && <p className="m-0 px-4 py-6 text-muted">Loading history…</p>}
            {log.isError && !log.data && (
              <p className="m-0 px-4 py-6 text-del">Could not load history: {log.error.message}</p>
            )}
            {empty && !log.isError && (
              <p className="m-0 px-4 py-6 text-muted">
                {q ? `No commits match “${q}”.` : 'This repository has no commits yet.'}
              </p>
            )}
          </CommitTable>
        </main>

        {selected === WIP ? (
          <WorkingCopySummary />
        ) : compared ? (
          <ComparisonDetails compared={compared} onClear={() => select(selected, 'only')} />
        ) : selected ? (
          <CommitDetails rev={selected} color={selectedColor} />
        ) : null}
      </div>
    </>
  )
}
