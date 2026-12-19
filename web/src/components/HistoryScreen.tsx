import { useCallback, useEffect } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useCommitColors, useHeadColor } from '../lanes'
import { plural } from '../lib/format'
import { useInGraph, useStatus } from '../queries'
import { useRepoLinks } from '../repo'
import { useRepoId } from '../repoId'
import { CommitDetails, WorkingCopySummary } from './CommitDetails'
import { CommitTable } from './history/CommitTable'
import { rememberVisit } from './history/lastSearch'
import { LaneFilter } from './history/LaneFilter'
import { OutsideGraph } from './history/OutsideGraph'
import { useGraphView } from './history/useGraphView'
import { rowHash, useHistoryRows, WIP } from './history/useHistoryRows'
import { Icon } from './Icon'
import { Sidebar } from './Sidebar'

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

  const select = useCallback(
    (hash: string) => {
      const next = new URLSearchParams(params)
      next.set('commit', hash)
      navigate({ search: next.toString() }, { replace: true })
    },
    [navigate, params],
  )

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
            inGraph={inGraph}
            onSelect={select}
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
        ) : selected ? (
          <CommitDetails rev={selected} color={selectedColor} />
        ) : null}
      </div>
    </>
  )
}
