import type { Virtualizer } from '@tanstack/react-virtual'
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { restoreStep, ScrollMemory } from './scrollMemory'
import type { HistoryRows } from './useHistoryRows'

/** Stop paging towards a remembered position after this many rows. */
const RESTORE_LIMIT = 20_000

const memory = new ScrollMemory()

interface Restore {
  /** The list being shown. */
  key: string
  /** The selection the list was put back for; null when it was not. */
  selected: string | null
  /** The offset still to scroll to, once enough rows are loaded. */
  target: number | null
}

/**
 * Remembers how far a list was scrolled, and on which commit, under `key`,
 * so that coming back to it with that commit selected (from its diff, say)
 * puts it where it was left. More rows are loaded first when the position
 * lies further down than what is loaded.
 *
 * Returns `keeps`, which tells whether a selection is the one the list was
 * put back for and so should not be scrolled to, and the scroll handler
 * that records the position.
 */
export function useScrollMemory(
  key: string,
  selected: string,
  { rows, log }: HistoryRows,
  virtualizer: Virtualizer<HTMLDivElement, Element>,
) {
  const restore = useRef<Restore | null>(null)
  const { hasNextPage, isFetchingNextPage, fetchNextPage, isPending, isPlaceholderData } = log
  // Rows left over from the previous query are not this list's.
  const ready = !isPending && !isPlaceholderData

  useLayoutEffect(() => {
    if (!ready) return
    let r = restore.current
    if (r?.key !== key) {
      const target = rows.length > 0 ? memory.recall(key, selected) : null
      r = restore.current = { key, selected: target === null ? null : selected, target }
    }
    if (r.selected !== selected) {
      // Another commit was chosen: it is shown instead.
      r.selected = null
      r.target = null
    }
    const el = virtualizer.scrollElement
    if (r.target === null || !el) return
    const canLoadMore = hasNextPage && rows.length < RESTORE_LIMIT
    if (restoreStep(r.target, el.scrollHeight - el.clientHeight, canLoadMore) === 'load') {
      if (!isFetchingNextPage) void fetchNextPage()
      return
    }
    const target = r.target
    r.target = null
    virtualizer.scrollToOffset(target)
  }, [key, selected, ready, rows.length, hasNextPage, isFetchingNextPage, fetchNextPage, virtualizer])

  const record = useCallback(() => {
    const r = restore.current
    const el = virtualizer.scrollElement
    // Until the list is back where it was, its offset is not the one to keep.
    if (r?.key !== key || r.target !== null || !el) return
    memory.save(key, el.scrollTop, selected)
  }, [key, selected, virtualizer])

  // A new selection is remembered even when it does not scroll the list.
  useEffect(record, [record])

  const onScroll = useCallback(() => {
    const r = restore.current
    // Scrolling by hand while rows load to reach the position gives it up.
    if (r?.key === key && r.target !== null) r.target = null
    record()
  }, [key, record])

  const keeps = useCallback(
    (hash: string) => restore.current?.key === key && restore.current.selected === hash,
    [key],
  )

  return { keeps, onScroll }
}
