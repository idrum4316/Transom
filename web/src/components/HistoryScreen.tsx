import { keepPreviousData, useInfiniteQuery } from '@tanstack/react-query'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ContextMenu } from 'radix-ui'
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useActions } from '../actions'
import { api } from '../api/client'
import type { Commit } from '../api/types'
import { sortBranches, tint, type ColorOf } from '../lib/colors'
import { initials, leafName, plural, relativeDate, shortHash } from '../lib/format'
import { graphWidth, layoutGraph, ROW_HEIGHT, type GraphCommit } from '../lib/graph'
import { commitColors, keys, useRepo, useRepoLinks } from '../repo'
import { CommitDetails, WorkingCopySummary } from './CommitDetails'
import { CommitGraph, type NodeKind } from './CommitGraph'
import { Icon } from './Icon'
import { Dropdown, renderEntries, type MenuEntry } from './Menu'
import { RefChips } from './RefChips'
import { Sidebar } from './Sidebar'

const PAGE = 400
const HEADER_HEIGHT = 32
const MAX_GRAPH_WIDTH = 300
const LANE_CHIPS = 6
/** Pseudo-hash of the uncommitted-changes row. */
const WIP = 'wip'
/** Stop paging towards a commit that is not in view after this many. */
const REVEAL_LIMIT = 20_000

type Row = { kind: 'wip' } | { kind: 'commit'; commit: Commit }

interface CommitRowProps {
  commit: Commit
  selected: boolean
  color: string
  colorOf: ColorOf
  headColor: string
  remotes: string[]
  flat: boolean
  onSelect: (hash: string) => void
}

const CommitRow = memo(function CommitRow(p: CommitRowProps) {
  const { commit: c, selected } = p
  const merge = c.parents.length > 1
  const bg = selected ? { background: tint(p.color, 13) } : undefined
  const dim = selected ? undefined : 'text-muted'
  return (
    <tr className="row" data-hash={c.hash} aria-selected={selected} onClick={() => p.onSelect(c.hash)}>
      <td style={{ padding: 0, ...bg }}>
        {p.flat && <span className="dot mx-auto block" style={{ background: 'var(--chip)' }} />}
      </td>
      <td style={bg}>
        <div className="d">
          <RefChips
            refs={c.refs}
            isHead={c.head}
            headColor={p.headColor}
            colorOf={p.colorOf}
            remotes={p.remotes}
          />
          <span className={`msg${selected ? ' font-medium' : ''}${merge && !selected ? ' text-muted' : ''}`}>
            {c.subject}
          </span>
        </div>
      </td>
      <td style={bg}>
        <div className="au" style={selected ? { color: 'var(--text)' } : undefined} title={c.email}>
          <span className="av">{initials(c.author)}</span>
          <span>{c.author}</span>
        </div>
      </td>
      <td style={bg}>
        <div className={dim}>{relativeDate(c.date)}</div>
      </td>
      <td style={bg}>
        <div className={`mono ${dim ?? ''}`}>{shortHash(c.hash)}</div>
      </td>
    </tr>
  )
})

function WipRow({ files, selected, color, onSelect }: { files: number; selected: boolean; color: string; onSelect: () => void }) {
  const bg = selected ? { background: tint(color, 13) } : undefined
  return (
    <tr className="row" data-hash={WIP} aria-selected={selected} onClick={onSelect}>
      <td style={{ padding: 0, ...bg }} />
      <td style={bg}>
        <div className="d">
          <span className="msg text-muted italic">Uncommitted changes</span>
          <span className="cnt">{plural(files, 'file')}</span>
        </div>
      </td>
      <td style={bg}>
        <div className="au">
          <span className="av">You</span>
          <span>You</span>
        </div>
      </td>
      <td style={bg}>
        <div className="text-muted">now</div>
      </td>
      <td style={bg}>
        <div className="mono text-muted">—</div>
      </td>
    </tr>
  )
}

/** Toggles for which local branches the graph follows. */
function LaneFilter() {
  const { refs, status, colorOf, hidden, toggleBranch } = useRepo()
  if (!refs || refs.branches.length < 2) return null

  // The default and current branches come first; the rest by recent activity.
  const ordered = sortBranches(refs.branches, refs.defaultBranch).sort((a, b) => {
    const rank = (n: string) => (n === refs.defaultBranch ? 0 : n === status?.branch ? 1 : 2)
    return rank(a.name) - rank(b.name) || b.date - a.date
  })
  const chips = ordered.slice(0, LANE_CHIPS)
  const rest = ordered.slice(LANE_CHIPS)
  const visible = refs.branches.filter((b) => !hidden.has(b.name)).length
  // Hiding the last visible branch would leave nothing to draw.
  const toggle = (name: string) => (hidden.has(name) || visible > 1) && toggleBranch(name)

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-0.5 text-xs text-muted">Show</span>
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
    </div>
  )
}

export function HistoryScreen() {
  const repo = useRepo()
  const { repoId, status, refs, colorOf, headColor, hidden } = repo
  const links = useRepoLinks()
  const actions = useActions()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const q = params.get('q') ?? ''
  const selectedParam = params.get('commit')

  // With every branch shown the log covers all refs; otherwise only the
  // chosen branches and the remote branches they track.
  const refFilter = useMemo(() => {
    if (!refs || hidden.size === 0) return []
    return refs.branches
      .filter((b) => !hidden.has(b.name))
      .flatMap((b) => [`refs/heads/${b.name}`, ...(b.upstream && !b.gone ? [`refs/remotes/${b.upstream}`] : [])])
  }, [refs, hidden])

  const log = useInfiniteQuery({
    queryKey: keys.log(repoId, refFilter, q),
    queryFn: ({ pageParam, signal }) => api.log(repoId, { limit: PAGE, skip: pageParam, refs: refFilter, q }, signal),
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      q || last.length < PAGE ? undefined : pages.reduce((n, p) => n + p.length, 0),
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  })
  const commits = useMemo(() => log.data?.pages.flat() ?? [], [log.data])

  const fileCount = status?.files.length ?? 0
  const head = status?.head ?? ''
  const remoteNames = useMemo(() => refs?.remotes.map((r) => r.name) ?? [], [refs])

  const { rows, rowIndex, layout, kinds } = useMemo(() => {
    const headLoaded = head !== '' && commits.some((c) => c.hash === head)
    const showWip = fileCount > 0 && !q && (headLoaded || (head === '' && commits.length === 0))
    const rows: Row[] = commits.map((commit) => ({ kind: 'commit', commit }))
    if (showWip) rows.unshift({ kind: 'wip' })

    const rowIndex = new Map<string, number>()
    rows.forEach((r, i) => rowIndex.set(r.kind === 'wip' ? WIP : r.commit.hash, i))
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
    rows.forEach((r, i) => r.kind === 'commit' && commitColors.set(r.commit.hash, layout.nodes[i].color))
  }, [layout, rows])

  // With nothing chosen, show HEAD — or the best match while searching.
  const firstRow = rows[0]?.kind === 'commit' ? rows[0].commit.hash : rows[0] ? WIP : ''
  const selected = selectedParam ?? (q ? firstRow : head || firstRow)
  const selectedRow = rowIndex.get(selected)
  const colorAt = (i: number | undefined) => (i !== undefined && layout ? layout.nodes[i].color : headColor)
  const selectedColor =
    selectedRow !== undefined && layout ? layout.nodes[selectedRow].color : (commitColors.get(selected) ?? headColor)

  const select = useCallback(
    (hash: string) => {
      const next = new URLSearchParams(params)
      next.set('commit', hash)
      navigate({ search: next.toString() }, { replace: true })
    },
    [navigate, params],
  )

  const scroller = useRef<HTMLDivElement>(null)
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 16,
    scrollMargin: HEADER_HEIGHT,
    scrollPaddingStart: HEADER_HEIGHT,
  })
  const items = virtualizer.getVirtualItems()
  const firstVisible = items[0]?.index ?? 0
  const lastVisible = items[items.length - 1]?.index ?? 0

  // Load the next page as the end of the list comes into view.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = log
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && lastVisible >= rows.length - 60) void fetchNextPage()
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, lastVisible, rows.length])

  // Bring a newly selected commit into view, paging towards it if it lies
  // further back than what is loaded.
  const reveal = useRef<string | null>(null)
  useEffect(() => {
    reveal.current = selected
  }, [selected])
  useEffect(() => {
    const want = reveal.current
    if (!want) return
    const index = rowIndex.get(want)
    if (index !== undefined) {
      virtualizer.scrollToIndex(index, { align: 'auto' })
      reveal.current = null
    } else if (hasNextPage && rows.length < REVEAL_LIMIT) {
      if (!isFetchingNextPage) void fetchNextPage()
    } else if (!log.isPending) {
      reveal.current = null
    }
  }, [selected, rowIndex, rows.length, hasNextPage, isFetchingNextPage, fetchNextPage, virtualizer, log.isPending])

  function onKeyDown(e: KeyboardEvent) {
    const step = e.key === 'ArrowDown' || e.key === 'j' ? 1 : e.key === 'ArrowUp' || e.key === 'k' ? -1 : 0
    if (step === 0 || e.metaKey || e.ctrlKey || e.altKey || rows.length === 0) return
    e.preventDefault()
    const at = selectedRow ?? (step > 0 ? -1 : rows.length)
    const next = rows[Math.min(rows.length - 1, Math.max(0, at + step))]
    select(next.kind === 'wip' ? WIP : next.commit.hash)
  }

  // One context menu serves every row; it is filled in for the row under
  // the pointer when it opens.
  const [menuCommit, setMenuCommit] = useState<Commit | null>(null)
  const commitMenu = (c: Commit): MenuEntry[] => {
    const short = shortHash(c.hash)
    const branch = status?.branch
    return [
      { label: 'Check out this commit', icon: 'commit', disabled: c.head, onSelect: () => actions.checkoutCommit(c.hash) },
      { label: 'New branch here…', icon: 'plus', onSelect: () => actions.createBranch(c.hash, short) },
      { label: 'New tag here…', icon: 'tag', onSelect: () => actions.createTag(c.hash, short) },
      'separator',
      {
        label: `Cherry-pick onto ${branch || 'HEAD'}…`,
        icon: 'cherry',
        disabled: c.head,
        onSelect: () => actions.cherryPick(c.hash, c.subject),
      },
      { label: 'Revert…', icon: 'undo', onSelect: () => actions.revert(c.hash, c.subject) },
      {
        label: `Reset ${branch || 'HEAD'} to here…`,
        icon: 'reset',
        disabled: c.head || !branch,
        onSelect: () => actions.reset(c.hash, c.subject),
      },
      'separator',
      { label: 'Copy commit hash', icon: 'copy', onSelect: () => actions.copy(c.hash, 'commit hash') },
    ]
  }

  const gw = layout ? Math.min(MAX_GRAPH_WIDTH, Math.max(100, graphWidth(layout.columns))) : 36
  const padTop = items.length > 0 ? items[0].start - HEADER_HEIGHT : 0
  const padBottom = items.length > 0 ? virtualizer.getTotalSize() - items[items.length - 1].end : 0
  const loading = log.isPending
  const empty = !loading && rows.length === 0

  return (
    <>
      <Sidebar selected={selected} />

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
              <div className="flex items-center gap-2 text-xs text-muted">
                {log.isFetching ? 'Searching…' : `${plural(rows.length, 'commit')} matching “${q}”`}
                <Link className="lane text-text no-underline" to={links.history()}>
                  <Icon name="x" size={12} />
                  Clear
                </Link>
              </div>
            ) : (
              <LaneFilter />
            )}
          </div>

          <ContextMenu.Root>
            <ContextMenu.Trigger asChild>
              <div
                ref={scroller}
                className="relative min-h-0 flex-1 overflow-auto outline-none"
                tabIndex={0}
                role="region"
                aria-label="Commit history"
                onKeyDown={onKeyDown}
                onContextMenu={(e) => {
                  const hash = (e.target as HTMLElement).closest('tr')?.dataset.hash
                  const index = hash ? rowIndex.get(hash) : undefined
                  const row = index !== undefined ? rows[index] : undefined
                  if (row?.kind === 'commit') {
                    setMenuCommit(row.commit)
                    select(row.commit.hash)
                  } else {
                    // Nothing to offer here; leave the browser's menu alone too.
                    e.preventDefault()
                  }
                }}
              >
                <div className="relative min-w-[760px]">
                  <table className="t" aria-rowcount={rows.length + 1}>
                    <colgroup>
                      <col style={{ width: gw }} />
                      <col />
                      <col style={{ width: 164 }} />
                      <col style={{ width: 104 }} />
                      <col style={{ width: 88 }} />
                    </colgroup>
                    <thead>
                      <tr>
                        <th scope="col">{layout ? 'Graph' : ''}</th>
                        <th scope="col">Description</th>
                        <th scope="col">Author</th>
                        <th scope="col">Date</th>
                        <th scope="col">Commit</th>
                      </tr>
                    </thead>
                    <tbody>
                      {padTop > 0 && (
                        <tr aria-hidden="true">
                          <td colSpan={5} style={{ height: padTop, padding: 0 }} />
                        </tr>
                      )}
                      {items.map((item) => {
                        const row = rows[item.index]
                        if (row.kind === 'wip') {
                          return (
                            <WipRow
                              key={WIP}
                              files={fileCount}
                              selected={selected === WIP}
                              color={colorAt(item.index)}
                              onSelect={() => select(WIP)}
                            />
                          )
                        }
                        return (
                          <CommitRow
                            key={row.commit.hash}
                            commit={row.commit}
                            selected={selected === row.commit.hash}
                            color={colorAt(item.index)}
                            colorOf={colorOf}
                            headColor={headColor}
                            remotes={remoteNames}
                            flat={!layout}
                            onSelect={select}
                          />
                        )
                      })}
                      {padBottom > 0 && (
                        <tr aria-hidden="true">
                          <td colSpan={5} style={{ height: padBottom, padding: 0 }} />
                        </tr>
                      )}
                    </tbody>
                  </table>
                  {layout && rows.length > 0 && (
                    <CommitGraph
                      layout={layout}
                      kinds={kinds}
                      first={firstVisible}
                      last={lastVisible}
                      width={gw}
                      top={HEADER_HEIGHT}
                    />
                  )}
                </div>

                {isFetchingNextPage && <p className="m-0 px-4 py-3 text-xs text-muted">Loading older commits…</p>}
                {loading && <p className="m-0 px-4 py-6 text-muted">Loading history…</p>}
                {log.isError && !log.data && (
                  <p className="m-0 px-4 py-6 text-del">Could not load history: {log.error.message}</p>
                )}
                {empty && !log.isError && (
                  <p className="m-0 px-4 py-6 text-muted">
                    {q ? `No commits match “${q}”.` : 'This repository has no commits yet.'}
                  </p>
                )}
              </div>
            </ContextMenu.Trigger>
            <ContextMenu.Portal>
              <ContextMenu.Content className="menu">
                {menuCommit && renderEntries(commitMenu(menuCommit), ContextMenu)}
              </ContextMenu.Content>
            </ContextMenu.Portal>
          </ContextMenu.Root>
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
