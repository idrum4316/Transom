import { useVirtualizer } from '@tanstack/react-virtual'
import { ContextMenu } from 'radix-ui'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Commit } from '../../api/types'
import { commitCommands as cc, menuEntries, useRepoCtx } from '../../commands'
import { useColorOf, useHeadColor } from '../../lanes'
import { keepsComparison, type PickKind } from '../../lib/compare'
import { plural, shortHash } from '../../lib/format'
import { COL_WIDTH, foldLayout, graphWidth, ROW_HEIGHT } from '../../lib/graph'
import { useRefs } from '../../queries'
import { CommitGraph } from '../CommitGraph'
import { renderEntries, type MenuEntry } from '../Menu'
import { CommitRow, WipRow } from './CommitRows'
import { rowHash, WIP, type HistoryRows } from './useHistoryRows'
import { useRevealCommit } from './useRevealCommit'
import { useScrollMemory } from './useScrollMemory'

const HEADER_HEIGHT = 32
const MAX_GRAPH_WIDTH = 300
/** Columns that fit in the widest graph; past them, lanes share the last. */
const MAX_GRAPH_COLUMNS = Math.floor(MAX_GRAPH_WIDTH / COL_WIDTH) - 1

interface Props {
  history: HistoryRows
  selected: string
  /** The commit the selected one is compared with, if any. */
  vs?: string
  /** The commits in the range between the two, when one is selected. */
  within: ReadonlySet<string>
  /**
   * Whether the selected commit, when it is not loaded, is in the history
   * further down; undefined while that is being asked.
   */
  inGraph: boolean | undefined
  onSelect: (hash: string, pick: PickKind) => void
  /** Selects two commits to compare, whatever is selected now. */
  onCompare: (hash: string, vs: string) => void
  /** Identifies the list whose scroll position is remembered across visits. */
  scrollKey: string
  /** Files in the uncommitted-changes row. */
  fileCount: number
  /** Status lines shown below the table. */
  children?: ReactNode
}

/**
 * The virtualised commit table with the graph drawn over it. It pages in
 * older commits as they come into view, keeps the selected commit in view,
 * moves the selection with the arrow keys (with Shift, extends it) and
 * offers a context menu per commit.
 */
export function CommitTable(props: Props) {
  const { history, selected, vs, within, inGraph, onSelect, onCompare, scrollKey, fileCount, children } = props
  const { rows, rowIndex, layout, kinds, log } = history
  const refs = useRefs()
  const colorOf = useColorOf()
  const headColor = useHeadColor()
  const repo = useRepoCtx()
  const remoteNames = useMemo(() => refs?.remotes.map((r) => r.name) ?? [], [refs])
  const selectedRow = rowIndex.get(selected)
  const colorAt = (i: number) => (layout ? layout.nodes[i].color : headColor)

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

  const scrollMemory = useScrollMemory(scrollKey, selected, history, virtualizer)
  useRevealCommit(selected, inGraph, scrollKey, history, virtualizer, scrollMemory.keeps)

  function onKeyDown(e: KeyboardEvent) {
    const step = e.key === 'ArrowDown' || e.key === 'j' ? 1 : e.key === 'ArrowUp' || e.key === 'k' ? -1 : 0
    if (step === 0 || e.metaKey || e.ctrlKey || e.altKey || rows.length === 0) return
    e.preventDefault()
    // The end last moved is the one that moves on.
    const at = (vs === undefined ? undefined : rowIndex.get(vs)) ?? selectedRow ?? (step > 0 ? -1 : rows.length)
    const next = Math.min(rows.length - 1, Math.max(0, at + step))
    onSelect(rowHash(rows[next]), e.shiftKey ? 'range' : 'only')
    // Only the selected commit is brought into view by itself.
    if (e.shiftKey) virtualizer.scrollToIndex(next, { align: 'auto' })
  }

  // One context menu serves every row; it is filled in for the row under
  // the pointer when it opens.
  const [menuCommit, setMenuCommit] = useState<Commit | null>(null)
  // The commit selected when the menu opened on another, to compare it with.
  const [menuOther, setMenuOther] = useState<string>()
  const commitMenu = (c: Commit): MenuEntry[] => [
    ...menuEntries({ ...repo, hash: c.hash, subject: c.subject, isHead: c.head === true }, [
      cc.checkout,
      cc.createBranch,
      cc.createTag,
      'separator',
      cc.cherryPick,
      cc.revert,
      cc.reset,
      'separator',
      cc.compare,
    ]),
    // The entry above compares with HEAD already.
    menuOther !== undefined &&
      menuOther !== repo.head && {
        label: `Compare with selected ${shortHash(menuOther)}`,
        icon: 'compare',
        onSelect: () => onCompare(c.hash, menuOther),
      },
    ...menuEntries({ ...repo, hash: c.hash, subject: c.subject, isHead: c.head === true }, [cc.copyHash]),
  ]

  const graph = useMemo(() => layout && foldLayout(layout, MAX_GRAPH_COLUMNS), [layout])
  const gw = graph ? Math.max(100, graphWidth(graph.columns)) : 36
  const padTop = items.length > 0 ? items[0].start - HEADER_HEIGHT : 0
  const padBottom = items.length > 0 ? virtualizer.getTotalSize() - items[items.length - 1].end : 0

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          ref={scroller}
          className="relative min-h-0 flex-1 overflow-auto outline-none"
          tabIndex={0}
          role="region"
          aria-label="Commit history"
          onKeyDown={onKeyDown}
          onScroll={scrollMemory.onScroll}
          onMouseDown={(e) => {
            // Shift-click extends the selection of commits, not of text.
            if (!e.shiftKey || !(e.target as HTMLElement).closest('tr.row')) return
            e.preventDefault()
            scroller.current?.focus({ preventScroll: true })
          }}
          onContextMenu={(e) => {
            const hash = (e.target as HTMLElement).closest('tr')?.dataset.hash
            const index = hash ? rowIndex.get(hash) : undefined
            const row = index !== undefined ? rows[index] : undefined
            if (row?.kind === 'commit') {
              const { hash } = row.commit
              setMenuCommit(row.commit)
              setMenuOther(selected && selected !== WIP && selected !== hash ? selected : undefined)
              // A comparison stays as it is under a menu opened on it.
              if (!keepsComparison({ commit: selected, vs }, within, hash)) onSelect(hash, 'only')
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
                  <th scope="col">
                    {graph && 'Graph'}
                    {graph && graph.folded > 0 && (
                      <span
                        className="cnt ml-1.5"
                        title={
                          `The graph needs ${plural(graph.folded - 1, 'more column')} than fit, so its last one ` +
                          `holds ${graph.folded} lanes. Show fewer branches to see them apart.`
                        }
                      >
                        +{graph.folded - 1}
                      </span>
                    )}
                  </th>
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
                        onSelect={() => onSelect(WIP, 'only')}
                      />
                    )
                  }
                  return (
                    <CommitRow
                      key={row.commit.hash}
                      commit={row.commit}
                      selected={selected === row.commit.hash || vs === row.commit.hash}
                      within={within.has(row.commit.hash)}
                      color={colorAt(item.index)}
                      colorOf={colorOf}
                      headColor={headColor}
                      remotes={remoteNames}
                      flat={!layout}
                      onSelect={onSelect}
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
            {graph && rows.length > 0 && (
              <CommitGraph
                layout={graph}
                kinds={kinds}
                first={firstVisible}
                last={lastVisible}
                width={gw}
                top={HEADER_HEIGHT}
              />
            )}
          </div>

          {children}
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="menu">
          {menuCommit && renderEntries(commitMenu(menuCommit), ContextMenu)}
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}
