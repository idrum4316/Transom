import type { Virtualizer } from '@tanstack/react-virtual'
import { useEffect, useRef } from 'react'
import type { HistoryRows } from './useHistoryRows'

/** Stop paging towards a commit that is not in view after this many. */
const REVEAL_LIMIT = 20_000

/**
 * Brings a newly selected commit into view, paging towards it if it lies
 * further back than what is loaded, which `inGraph` says (undefined while
 * that is being asked). The selection is looked for again whenever the list
 * changes, as `listKey` tells: a commit outside the graph is reached once
 * a branch that has it is added. A commit that `keeps` claims is left where
 * it is: the list is being put back where it was left on it.
 */
export function useRevealCommit(
  selected: string,
  inGraph: boolean | undefined,
  listKey: string,
  { rows, rowIndex, log }: HistoryRows,
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  keeps: (hash: string) => boolean,
) {
  const { hasNextPage, isFetchingNextPage, fetchNextPage, isPending, isPlaceholderData } = log
  const reveal = useRef<string | null>(null)
  useEffect(() => {
    reveal.current = selected
  }, [selected, listKey])
  useEffect(() => {
    const want = reveal.current
    // Rows left over from the previous list are not this one's.
    if (!want || isPlaceholderData) return
    const index = rowIndex.get(want)
    if (index !== undefined) {
      if (!keeps(want)) virtualizer.scrollToIndex(index, { align: 'auto' })
      reveal.current = null
    } else if (inGraph === false || !hasNextPage || rows.length >= REVEAL_LIMIT) {
      if (!isPending) reveal.current = null
    } else if (inGraph && !isFetchingNextPage) {
      void fetchNextPage()
    }
  }, [
    selected,
    inGraph,
    rowIndex,
    rows.length,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPage,
    virtualizer,
    isPending,
    isPlaceholderData,
    keeps,
  ])
}
