/**
 * Server data. Every query key and its options live here, behind hooks;
 * components never build keys or read the cache themselves. TanStack Query
 * shares one request between every caller of the same hook.
 */
import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { actionRefreshes, type ActionName, type Refresh } from './api/actions'
import { api, type DiffTarget, type GraphView } from './api/client'
import type { Change, FileDiff, Status } from './api/types'
import { followChanges, staleAfter, useFeedLive } from './feed'
import type { Compared } from './lib/compare'
import { highlight } from './highlight/client'
import { canHighlight, highlightDiff, needsWholeFile, type DiffHighlights } from './highlight/diff'
import { useRepoId } from './repoId'

/** Query keys. Everything about one repository lives under ['repo', id]. */
export const keys = {
  meta: ['meta'] as const,
  dirs: (path: string) => ['dirs', path] as const,
  repo: (id: string) => ['repo', id] as const,
  status: (id: string) => ['repo', id, 'status'] as const,
  refs: (id: string) => ['repo', id, 'refs'] as const,
  /** Every history listing: the graph's pages and the recent commits. */
  logs: (id: string) => ['repo', id, 'log'] as const,
  log: (id: string, view: GraphView, q: string) => ['repo', id, 'log', { view, q }] as const,
  /** Whether a commit is in a view's history; it changes when refs do, as the log does. */
  inGraph: (id: string, rev: string, view: GraphView) => ['repo', id, 'log', 'in-graph', rev, view] as const,
  recentCommits: (id: string) => ['repo', id, 'log', 'recent'] as const,
  commits: (id: string) => ['repo', id, 'commit'] as const,
  commit: (id: string, rev: string) => ['repo', id, 'commit', rev] as const,
  commitBranches: (id: string, rev: string) => ['repo', id, 'commit', rev, 'branches'] as const,
  comparisons: (id: string) => ['repo', id, 'compare'] as const,
  comparison: (id: string, c: Compared) => ['repo', id, 'compare', c.from, c.to, c.mode ?? 'merge-base'] as const,
  paletteSearches: (id: string) => ['repo', id, 'palette'] as const,
  palette: (id: string, q: string) => ['repo', id, 'palette', q] as const,
  /** Diffs of working-copy files live under worktreeDiffs, commit diffs beside them. */
  diff: (id: string, target: DiffTarget, opts: DiffOptions) =>
    ['repo', id, 'diff', 'scope' in target ? 'worktree' : 'commit', target, opts] as const,
  worktreeDiffs: (id: string) => ['repo', id, 'diff', 'worktree'] as const,
  /**
   * A diff's highlighting, under the version of the contents it compares:
   * what it was made from cannot change, so nothing refreshes it.
   */
  highlights: (id: string, diff: Pick<FileDiff, 'path' | 'oldPath' | 'version'>, opts: DiffOptions) =>
    ['repo', id, 'highlights', diff.path, diff.oldPath, diff.version, opts] as const,
  /** The submodule list, under the status hashes it was loaded at; see useSubmodules. */
  submodules: (id: string, at: string) => ['repo', id, 'submodules', at] as const,
}

const refreshKeys: Record<Refresh, (id: string) => readonly unknown[]> = {
  status: keys.status,
  worktree: keys.worktreeDiffs,
  refs: keys.refs,
}

/**
 * Refreshes the data an action may have changed, as its entry in
 * actionRefreshes declares. History and commits are left to
 * refreshAfterRefsMoved, which a new refsHash in status triggers.
 */
export function refreshAfter(qc: QueryClient, repoId: string, action: ActionName): Promise<void> {
  return Promise.all(
    actionRefreshes[action].map((r) => qc.invalidateQueries({ queryKey: refreshKeys[r](repoId) })),
  ).then(() => undefined)
}

/** Refreshes everything that depends on where refs point: refs, history, commits, comparisons and searches. */
export function refreshAfterRefsMoved(qc: QueryClient, repoId: string): Promise<void> {
  return Promise.all(
    [keys.refs, keys.logs, keys.commits, keys.comparisons, keys.paletteSearches].map((key) =>
      qc.invalidateQueries({ queryKey: key(repoId) }),
    ),
  ).then(() => undefined)
}

/**
 * Follows the repository's change feed, reloading status and working-copy
 * diffs when it reports they changed. Returns whether the feed is connected;
 * while it is not, those queries poll instead.
 */
export function useChangeFeed(repoId: string): boolean {
  const qc = useQueryClient()
  const [live, setLive] = useState(false)
  useEffect(() => {
    let prev: Change | undefined
    return followChanges(
      repoId,
      (change) => {
        const stale = staleAfter(change, qc.getQueryData<Status>(keys.status(repoId)), prev)
        prev = change
        if (stale.status) void qc.invalidateQueries({ queryKey: keys.status(repoId) })
        if (stale.worktree) void qc.invalidateQueries({ queryKey: keys.worktreeDiffs(repoId) })
      },
      setLive,
    )
  }, [qc, repoId])
  return live
}

/** Polling intervals for when the change feed is not connected. */
const STATUS_POLL_MS = 3000
const DIFF_POLL_MS = 4000
/** Commits per page of the history graph. */
const LOG_PAGE = 400
/** Commits the palette offers before anything is typed. */
const RECENT_COMMITS = 30
/** Commits a palette search returns. */
const PALETTE_RESULTS = 12

/** Server metadata, including the list of open repositories. */
export function useMeta() {
  return useQuery({ queryKey: keys.meta, queryFn: api.meta, staleTime: 60_000 })
}

/** Reloads the server metadata, after a repository is added or removed. */
export function useRefreshMeta(): () => Promise<void> {
  const qc = useQueryClient()
  return useCallback(() => qc.invalidateQueries({ queryKey: keys.meta }), [qc])
}

/** Directories on the server under path, for completing repository paths. */
export function useDirs(path: string, enabled: boolean) {
  return useQuery({
    queryKey: keys.dirs(path),
    queryFn: ({ signal }) => api.dirs(path, signal),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  }).data
}

/**
 * Working copy status, kept current by the change feed (or polled without
 * it); its refsHash tells when refs move.
 */
export function useStatus() {
  const repoId = useRepoId()
  const live = useFeedLive()
  return useQuery({
    queryKey: keys.status(repoId),
    queryFn: ({ signal }) => api.status(repoId, signal),
    refetchInterval: live ? false : STATUS_POLL_MS,
  }).data
}

/** Branches, remotes, tags and stashes. */
export function useRefs() {
  const repoId = useRepoId()
  return useQuery({
    queryKey: keys.refs(repoId),
    queryFn: ({ signal }) => api.refs(repoId, signal),
    staleTime: Infinity,
  }).data
}

/**
 * History in pages, limited to what a view follows and, when q is set, to
 * commits matching it. A search is not paged.
 */
export function useLog(view: GraphView, q: string) {
  const repoId = useRepoId()
  return useInfiniteQuery({
    queryKey: keys.log(repoId, view, q),
    queryFn: ({ pageParam, signal }) => api.log(repoId, { limit: LOG_PAGE, skip: pageParam, view, q }, signal),
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      q || last.length < LOG_PAGE ? undefined : pages.reduce((n, p) => n + p.length, 0),
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  })
}

/**
 * Whether a commit is in the history a view follows: true, false, or
 * undefined while the server is asked. A commit it cannot answer for, such
 * as one that does not exist, counts as not in it.
 */
export function useInGraph(rev: string, view: GraphView, enabled: boolean): boolean | undefined {
  const repoId = useRepoId()
  const query = useQuery({
    queryKey: keys.inGraph(repoId, rev, view),
    queryFn: ({ signal }) => api.inGraph(repoId, rev, view, signal),
    enabled: enabled && !!rev,
    staleTime: Infinity,
  })
  if (!enabled) return undefined
  return query.isError ? false : query.data?.inGraph
}

/** The newest commits across all refs; empty until loaded. */
export function useRecentCommits() {
  const repoId = useRepoId()
  return useQuery({
    queryKey: keys.recentCommits(repoId),
    queryFn: ({ signal }) => api.log(repoId, { limit: RECENT_COMMITS }, signal),
    staleTime: Infinity,
  }).data
}

/** Commits matching q, searching metadata only so it can run as the user types. */
export function usePaletteSearch(q: string, enabled: boolean) {
  const repoId = useRepoId()
  return useQuery({
    queryKey: keys.palette(repoId, q),
    // Finding commits by file path is too slow to run per keystroke.
    queryFn: ({ signal }) => api.log(repoId, { limit: PALETTE_RESULTS, q, paths: false }, signal),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })
}

/** One commit with its files. While another loads, the previous one stays as placeholder data. */
export function useCommit(rev: string | undefined) {
  const repoId = useRepoId()
  return useQuery({
    queryKey: keys.commit(repoId, rev ?? ''),
    queryFn: ({ signal }) => api.commit(repoId, rev!, signal),
    enabled: !!rev,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  })
}

/** Branches that contain a commit; undefined until the server has walked history. */
export function useCommitBranches(rev: string | undefined) {
  const repoId = useRepoId()
  return useQuery({
    queryKey: keys.commitBranches(repoId, rev ?? ''),
    queryFn: ({ signal }) => api.commitBranches(repoId, rev!, signal),
    enabled: !!rev,
    staleTime: Infinity,
  }).data
}

/** What differs between two revisions. While another pair loads, the previous one stays as placeholder data. */
export function useComparison(compared: Compared | undefined) {
  const repoId = useRepoId()
  return useQuery({
    queryKey: keys.comparison(repoId, compared ?? { from: '', to: '' }),
    queryFn: ({ signal }) => api.compare(repoId, compared!, signal),
    enabled: !!compared,
    staleTime: Infinity,
    placeholderData: compared && keepPreviousData,
  })
}

export interface DiffOptions {
  ignoreWhitespace?: boolean
  full?: boolean
}

/**
 * A file's diff. Live diffs, of working-copy files, change under us: the
 * change feed reloads them, or they are polled while it is not connected.
 */
export function useDiff(target: DiffTarget, opts: DiffOptions, live: boolean) {
  const repoId = useRepoId()
  const feedLive = useFeedLive()
  return useQuery({
    queryKey: keys.diff(repoId, target, opts),
    queryFn: ({ signal }) => api.diff(repoId, target, opts, signal),
    placeholderData: keepPreviousData,
    refetchInterval: live && !feedLive ? DIFF_POLL_MS : false,
    staleTime: live ? 0 : Infinity,
  })
}

/**
 * Syntax highlighting for the diff useDiff returned, once it is ready. While
 * a newer diff of the same file is highlighted, the last one's stands in.
 */
export function useDiffHighlights(
  query: ReturnType<typeof useDiff>,
  target: DiffTarget,
  opts: DiffOptions,
): DiffHighlights | undefined {
  const repoId = useRepoId()
  const qc = useQueryClient()
  // While the next diff loads, the last one is still shown: go by what that
  // one was loaded with, not by what is being asked for.
  const [shown, setShown] = useState<{ diff: FileDiff; target: DiffTarget; opts: DiffOptions }>()
  if (query.data && !query.isPlaceholderData && shown?.diff !== query.data) {
    setShown({ diff: query.data, target, opts })
  }
  const diff = shown?.diff

  const { data } = useQuery({
    queryKey: keys.highlights(repoId, diff ?? { path: '' }, shown?.opts ?? {}),
    queryFn: async ({ signal }) => {
      const { diff, target, opts } = shown!
      let source = diff
      if (!opts.full && needsWholeFile(diff)) {
        const fullOpts = { ...opts, full: true }
        const fullKey = keys.diff(repoId, target, fullOpts)
        let whole = qc.getQueryData<FileDiff>(fullKey)
        if (whole?.version !== diff.version) {
          // Without the whole file, the lines shown are still worth highlighting.
          whole = await api.diff(repoId, target, fullOpts, signal).catch(() => undefined)
          signal.throwIfAborted()
          // Kept, so that showing the whole file is immediate.
          if (whole) qc.setQueryData(fullKey, whole)
        }
        // The file may have changed since; its new diff is then on its way.
        if (whole && whole.version === diff.version && !whole.truncated) source = whole
      }
      return highlightDiff(source, highlight, signal)
    },
    enabled: !!diff?.version && canHighlight(diff),
    staleTime: Infinity,
    // Plain text will do if it failed; trying again each time the window is focused won't help.
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    structuralSharing: false,
    placeholderData: (last, lastQuery) => (lastQuery?.queryKey[3] === diff?.path ? last : undefined),
  })
  return data ?? undefined
}

/**
 * Every submodule and its state. Each load is kept under the status hashes
 * it was loaded at, so the list is loaded again whenever worktreeHash or
 * refsHash moves: after an action, or a change made in a terminal that the
 * change feed (or polling) reported.
 */
export function useSubmodules() {
  const repoId = useRepoId()
  const status = useStatus()
  const at = status ? `${status.refsHash} ${status.worktreeHash}` : ''
  return useQuery({
    queryKey: keys.submodules(repoId, at),
    queryFn: ({ signal }) => api.submodules(repoId, signal),
    enabled: !!status,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  }).data
}
