import type { Virtualizer } from '@tanstack/react-virtual'
import { useCallback, useLayoutEffect, useRef, useState, type UIEvent } from 'react'

/** Last scroll offset of each history list, kept for the page's lifetime. */
const offsets = new Map<string, number>()

/**
 * Remembers how far a list was scrolled, under `key`, so that coming back
 * to it (from a diff, say) puts it where it was left. The offset is put
 * back once there are rows to scroll through.
 *
 * Returns whether an offset is being put back, so the caller can leave the
 * selection where it was rather than scroll to it, and the scroll handler
 * that records the offset.
 */
export function useScrollMemory(
  key: string,
  rowCount: number,
  virtualizer: Virtualizer<HTMLDivElement, Element>,
): { restoring: boolean; onScroll: (e: UIEvent<HTMLElement>) => void } {
  const [saved] = useState(() => offsets.get(key))
  const restored = useRef(false)

  useLayoutEffect(() => {
    if (restored.current || saved === undefined || rowCount === 0) return
    restored.current = true
    virtualizer.scrollToOffset(saved)
  }, [saved, rowCount, virtualizer])

  const onScroll = useCallback(
    (e: UIEvent<HTMLElement>) => {
      offsets.set(key, e.currentTarget.scrollTop)
    },
    [key],
  )

  return { restoring: saved !== undefined, onScroll }
}
