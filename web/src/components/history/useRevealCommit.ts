import type { Virtualizer } from '@tanstack/react-virtual'
import { useEffect, useRef } from 'react'
import type { HistoryRows } from './useHistoryRows'

/** Stop paging towards a commit that is not in view after this many. */
const REVEAL_LIMIT = 20_000

/**
 * Brings a newly selected commit into view, paging towards it if it lies
 * further back than what is loaded. A commit that `keeps` claims is left
 * where it is: the list is being put back where it was left on it.
 */
export function useRevealCommit(
  selected: string,
  { rows, rowIndex, log }: HistoryRows,
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  keeps: (hash: string) => boolean,
) {
  const { hasNextPage, isFetchingNextPage, fetchNextPage, isPending } = log
  const reveal = useRef<string | null>(null)
  useEffect(() => {
    reveal.current = selected
  }, [selected])
  useEffect(() => {
    const want = reveal.current
    if (!want) return
    const index = rowIndex.get(want)
    if (index !== undefined) {
      if (!keeps(want)) virtualizer.scrollToIndex(index, { align: 'auto' })
      reveal.current = null
    } else if (hasNextPage && rows.length < REVEAL_LIMIT) {
      if (!isFetchingNextPage) void fetchNextPage()
    } else if (!isPending) {
      reveal.current = null
    }
  }, [selected, rowIndex, rows.length, hasNextPage, isFetchingNextPage, fetchNextPage, virtualizer, isPending, keeps])
}
