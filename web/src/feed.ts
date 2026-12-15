/**
 * The server's change feed: one event stream per open repository that says
 * when its refs or working copy change, so nothing needs polling while it
 * is connected. See handleEvents in internal/server/feed.go.
 */
import { createContext, useContext } from 'react'
import { api } from './api/client'
import type { Change, Status } from './api/types'

/** Whether the open repository's change feed is connected; polling stands in while it is not. */
export const FeedLiveContext = createContext(false)

export function useFeedLive(): boolean {
  return useContext(FeedLiveContext)
}

/** What a change makes stale. */
export interface Stale {
  /** Status, and with it (through refsHash) history. */
  status: boolean
  /** Diffs of working-copy files. */
  worktree: boolean
}

/**
 * Decides what to reload on a change, given the status loaded so far and the
 * change before this one (undefined for the first since the page loaded).
 * Status is compared with the change, so a status already loaded since, say
 * after an action, is not loaded again. Diffs carry no hash, so they are
 * compared through the previous change, or the status when there was none.
 */
export function staleAfter(change: Change, status: Status | undefined, prev: Change | undefined): Stale {
  return {
    status: !status || status.refsHash !== change.refsHash || status.worktreeHash !== change.worktreeHash,
    worktree: (prev ?? status)?.worktreeHash !== change.worktreeHash,
  }
}

/** How long to wait before reopening a feed the server closed. */
const REOPEN_MS = 10_000

/**
 * Follows a repository's changes until the returned function is called.
 * onLive reports when the feed connects and drops. The browser reconnects
 * after a dropped connection by itself; a stream the server refused is
 * reopened after a while.
 *
 * The stream is closed while the tab is hidden and reopened when it is
 * shown, whose first event then says what changed meanwhile. Over HTTP/1.1
 * browsers allow about six connections per host, so open streams in
 * background tabs would otherwise leave none for requests. Polling does not
 * stand in while hidden, as queries do not poll in background tabs.
 */
export function followChanges(
  repoId: string,
  onChange: (c: Change) => void,
  onLive: (live: boolean) => void,
): () => void {
  if (typeof EventSource === 'undefined') return () => {}
  let source: EventSource | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false

  const close = () => {
    clearTimeout(timer)
    source?.close()
    source = undefined
    onLive(false)
  }

  const open = () => {
    const es = new EventSource(api.eventsUrl(repoId))
    source = es
    es.onopen = () => onLive(true)
    es.onmessage = (e: MessageEvent<string>) => {
      try {
        onChange(JSON.parse(e.data) as Change)
      } catch {
        // Not a change; ignore it.
      }
    }
    es.onerror = () => {
      onLive(false)
      if (es.readyState === EventSource.CLOSED && !stopped && source === es) timer = setTimeout(open, REOPEN_MS)
    }
  }

  const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
  const onVisibility = () => {
    if (stopped) return
    if (hidden()) close()
    else if (!source) open()
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
  if (!hidden()) open()

  return () => {
    stopped = true
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
    close()
  }
}
