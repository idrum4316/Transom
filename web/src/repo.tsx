import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { actionRefreshes, type ActionBodies, type ActionName, type Refresh } from './api/actions'
import { api } from './api/client'
import type { DiffTarget, Refs, RepoInfo, Status } from './api/types'
import { branchColors, laneColor, type ColorOf } from './lib/colors'
import { toast } from './state/toast'

/** Query keys. Everything about one repository lives under ['repo', id]. */
export const keys = {
  meta: ['meta'] as const,
  repo: (id: string) => ['repo', id] as const,
  status: (id: string) => ['repo', id, 'status'] as const,
  refs: (id: string) => ['repo', id, 'refs'] as const,
  log: (id: string, refs: string[], q: string) => ['repo', id, 'log', { refs, q }] as const,
  commit: (id: string, rev: string) => ['repo', id, 'commit', rev] as const,
  commitBranches: (id: string, rev: string) => ['repo', id, 'commit', rev, 'branches'] as const,
  palette: (id: string, q: string) => ['repo', id, 'palette', q] as const,
  /** Diffs of working-copy files live under worktreeDiffs, commit diffs beside them. */
  diff: (id: string, target: DiffTarget, opts: object) =>
    ['repo', id, 'diff', 'scope' in target ? 'worktree' : 'commit', target, opts] as const,
  worktreeDiffs: (id: string) => ['repo', id, 'diff', 'worktree'] as const,
}

const refreshKeys: Record<Refresh, (id: string) => readonly unknown[]> = {
  status: keys.status,
  worktree: keys.worktreeDiffs,
  refs: keys.refs,
}

/**
 * Refreshes the data an action may have changed, as its entry in
 * actionRefreshes declares. History and commits are left to the refsHash
 * check in RepoProvider.
 */
export function refreshAfter(qc: QueryClient, repoId: string, action: ActionName): Promise<void> {
  return Promise.all(
    actionRefreshes[action].map((r) => qc.invalidateQueries({ queryKey: refreshKeys[r](repoId) })),
  ).then(() => undefined)
}

export type DialogState =
  | { type: 'branch'; startPoint?: string; startLabel?: string }
  | { type: 'tag'; rev: string; label: string }
  | { type: 'stash' }
  | { type: 'reset'; hash: string; subject: string }
  | { type: 'open-repo' }
  | {
      type: 'confirm'
      title: string
      body: ReactNode
      confirm: string
      danger?: boolean
      action: () => Promise<unknown> | void
    }

export interface RunOptions {
  /** Toast shown on success. Omit for quiet actions such as staging. */
  ok?: string
  /** Heading of the error toast; git's message follows it. */
  fail: string
  /** Include what git printed in the success toast. */
  showOutput?: boolean
}

/** Which actions are running, by name. */
export type Busy = Partial<Record<ActionName, boolean>>

interface RepoContextValue {
  repoId: string
  info?: RepoInfo
  repos: RepoInfo[]
  status?: Status
  refs?: Refs
  /** Lane colour of a branch, shared by the sidebar, graph and ref chips. */
  colorOf: ColorOf
  /** Lane colour of the checked-out branch. */
  headColor: string
  /** Names of actions currently running, for button spinners. */
  busy: Busy
  /** Runs a mutating action, reports the outcome and refreshes the data. */
  run: <K extends ActionName>(action: K, body: ActionBodies[K], opts: RunOptions) => Promise<boolean>
  dialog: DialogState | null
  openDialog: (d: DialogState) => void
  closeDialog: () => void
  palette: { open: boolean; prefix: string }
  openPalette: (prefix?: string) => void
  closePalette: () => void
  /** Local branches hidden from the history graph. */
  hidden: ReadonlySet<string>
  toggleBranch: (name: string) => void
}

const RepoContext = createContext<RepoContextValue | null>(null)

export function useRepo(): RepoContextValue {
  const ctx = useContext(RepoContext)
  if (!ctx) throw new Error('useRepo must be used inside RepoProvider')
  return ctx
}

const STATUS_POLL_MS = 3000

export function RepoProvider({ repoId, repos, children }: { repoId: string; repos: RepoInfo[]; children: ReactNode }) {
  const qc = useQueryClient()

  const status = useQuery({
    queryKey: keys.status(repoId),
    queryFn: ({ signal }) => api.status(repoId, signal),
    refetchInterval: STATUS_POLL_MS,
  }).data
  const refs = useQuery({
    queryKey: keys.refs(repoId),
    queryFn: ({ signal }) => api.refs(repoId, signal),
    staleTime: Infinity,
  }).data

  // The status poll doubles as a change detector: when any ref moves (a
  // commit in a terminal, a fetch elsewhere) history is reloaded.
  const lastRefsHash = useRef<string | undefined>(undefined)
  useEffect(() => {
    const hash = status?.refsHash
    if (!hash) return
    if (lastRefsHash.current && lastRefsHash.current !== hash) {
      for (const part of ['refs', 'log', 'commit', 'palette']) {
        void qc.invalidateQueries({ queryKey: ['repo', repoId, part] })
      }
    }
    lastRefsHash.current = hash
  }, [status?.refsHash, qc, repoId])

  const [busy, setBusy] = useState<Busy>({})
  const run = useCallback(
    async <K extends ActionName>(action: K, body: ActionBodies[K], opts: RunOptions) => {
      setBusy((b) => ({ ...b, [action]: true }))
      try {
        const res = await api.action(repoId, action, body)
        if (opts.ok) toast.success(opts.ok, opts.showOutput ? res.output : undefined)
        return true
      } catch (err) {
        toast.error(opts.fail, err instanceof Error ? err.message : String(err))
        return false
      } finally {
        setBusy((b) => ({ ...b, [action]: false }))
        // Refresh even after a failure: a merge that stopped on conflicts
        // has still changed the working copy.
        void refreshAfter(qc, repoId, action)
      }
    },
    [qc, repoId],
  )

  const [dialog, setDialog] = useState<DialogState | null>(null)
  const [palette, setPalette] = useState({ open: false, prefix: '' })
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())

  const openPalette = useCallback((prefix = '') => setPalette({ open: true, prefix }), [])
  const closePalette = useCallback(() => setPalette((p) => ({ ...p, open: false })), [])
  const closeDialog = useCallback(() => setDialog(null), [])
  const toggleBranch = useCallback((name: string) => {
    setHidden((prev) => {
      const next = new Set(prev)
      if (!next.delete(name)) next.add(name)
      return next
    })
  }, [])

  const colorOf = useMemo<ColorOf>(() => {
    if (!refs) return () => laneColor(0)
    return branchColors(
      refs.branches,
      refs.defaultBranch,
      refs.remotes.map((r) => r.name),
    )
  }, [refs])
  const headColor = status?.branch ? colorOf(status.branch) : laneColor(0)

  const value = useMemo<RepoContextValue>(
    () => ({
      repoId,
      info: repos.find((r) => r.id === repoId),
      repos,
      status,
      refs,
      colorOf,
      headColor,
      busy,
      run,
      dialog,
      openDialog: setDialog,
      closeDialog,
      palette,
      openPalette,
      closePalette,
      hidden,
      toggleBranch,
    }),
    [
      repoId,
      repos,
      status,
      refs,
      colorOf,
      headColor,
      busy,
      run,
      dialog,
      closeDialog,
      palette,
      openPalette,
      closePalette,
      hidden,
      toggleBranch,
    ],
  )

  return <RepoContext.Provider value={value}>{children}</RepoContext.Provider>
}

/** URLs of the screens of the current repository. */
export function useRepoLinks() {
  const { repoId } = useRepo()
  return useMemo(() => {
    const base = `/r/${encodeURIComponent(repoId)}`
    return {
      history: (commit?: string) => `${base}/history${commit ? `?commit=${commit}` : ''}`,
      search: (q: string) => `${base}/history?q=${encodeURIComponent(q)}`,
      diff: (hash: string, path?: string) =>
        `${base}/commit/${hash}${path ? `?path=${encodeURIComponent(path)}` : ''}`,
      changes: (path?: string, staged?: boolean) =>
        `${base}/changes${path ? `?path=${encodeURIComponent(path)}${staged ? '&staged=1' : ''}` : ''}`,
    }
  }, [repoId])
}

/**
 * Lane colours of commits as last laid out by the history graph, so other
 * screens can carry a commit's colour with it.
 */
export const commitColors = new Map<string, string>()
