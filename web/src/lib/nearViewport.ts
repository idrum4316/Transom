import { useEffect, useRef, useState } from 'react'

/** Marks the element whose scrolling useNearViewport follows. */
export const SCROLL_ROOT = { 'data-scroll-root': '' }

/** How far outside the scroll area counts as near, so scrolling rarely outruns it. */
const MARGIN = '1200px 0px'

interface Watcher {
  observer: IntersectionObserver
  seen: Map<Element, () => void>
}

// One observer per scroll area, however many elements it follows.
const watchers = new WeakMap<Element, Watcher>()

function watcherFor(root: Element): Watcher {
  let w = watchers.get(root)
  if (!w) {
    const seen: Watcher['seen'] = new Map()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) seen.get(e.target)?.()
      },
      { root, rootMargin: MARGIN },
    )
    w = { observer, seen }
    watchers.set(root, w)
  }
  return w
}

/**
 * Whether an element has come near the visible part of the scroll area it is
 * in. It stays true from then on: dropping what was rendered would clear a
 * text selection that reaches back there.
 */
export function useNearViewport<T extends Element>(initially: boolean) {
  const ref = useRef<T>(null)
  const [near, setNear] = useState(initially)
  useEffect(() => {
    const el = ref.current
    if (near || !el) return
    const root = el.closest('[data-scroll-root]')
    if (!root) {
      setNear(true)
      return
    }
    const { observer, seen } = watcherFor(root)
    seen.set(el, () => setNear(true))
    observer.observe(el)
    return () => {
      observer.unobserve(el)
      seen.delete(el)
    }
  }, [near])
  return { ref, near }
}
