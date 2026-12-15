import { useQueryClient } from '@tanstack/react-query'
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
import type { ActionBodies, ActionName } from './api/actions'
import { api } from './api/client'
import type { RepoInfo } from './api/types'
import { CommitColors, CommitColorsContext } from './lanes'
import { refreshAfter, refreshAfterRefsMoved, useStatus } from './queries'
import { RepoIdContext, useRepoId } from './repoId'
import { toast } from './state/toast'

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

/**
 * The open repository's commands and UI state. Server data is not here:
 * read it with the hooks in queries.ts, and lane colours with lanes.ts.
 */
interface RepoContextValue {
  repoId: string
  info?: RepoInfo
  repos: RepoInfo[]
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

/**
 * The status poll doubles as a change detector: when any ref moves (a commit
 * in a terminal, a fetch elsewhere) history is reloaded.
 */
function RefsWatcher() {
  const qc = useQueryClient()
  const repoId = useRepoId()
  const hash = useStatus()?.refsHash
  const lastRefsHash = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!hash) return
    if (lastRefsHash.current && lastRefsHash.current !== hash) void refreshAfterRefsMoved(qc, repoId)
    lastRefsHash.current = hash
  }, [hash, qc, repoId])
  return null
}

export function RepoProvider({ repoId, repos, children }: { repoId: string; repos: RepoInfo[]; children: ReactNode }) {
  const qc = useQueryClient()
  // Commit colours belong to one repository; App keys this provider by it.
  const [commitColors] = useState(() => new CommitColors())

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

  const value = useMemo<RepoContextValue>(
    () => ({
      repoId,
      info: repos.find((r) => r.id === repoId),
      repos,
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
    [repoId, repos, busy, run, dialog, closeDialog, palette, openPalette, closePalette, hidden, toggleBranch],
  )

  return (
    <RepoIdContext.Provider value={repoId}>
      <CommitColorsContext.Provider value={commitColors}>
        <RepoContext.Provider value={value}>
          <RefsWatcher />
          {children}
        </RepoContext.Provider>
      </CommitColorsContext.Provider>
    </RepoIdContext.Provider>
  )
}

const repoBase = (id: string) => `/r/${encodeURIComponent(id)}`

/** URL of a repository's landing screen, its history. */
export function repoUrl(id: string): string {
  return `${repoBase(id)}/history`
}

/** URLs of the screens of the current repository. */
export function useRepoLinks() {
  const repoId = useRepoId()
  return useMemo(() => {
    const base = repoBase(repoId)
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
