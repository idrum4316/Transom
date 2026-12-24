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
import { isJobAction, type ActionBodies, type ActionName, type JobAction } from './api/actions'
import { api } from './api/client'
import { followJob, jobError } from './api/jobs'
import type { ActionResult, Job, Remote, RepoInfo } from './api/types'
import { CommitColors, CommitColorsContext } from './lanes'
import { FeedLiveContext } from './feed'
import type { Compared } from './lib/compare'
import { refreshAfter, refreshAfterRefsMoved, useChangeFeed, useStatus } from './queries'
import { RepoIdContext, useRepoId } from './repoId'
import { toast } from './state/toast'

export type DialogState =
  | { type: 'branch'; startPoint?: string; startLabel?: string }
  | { type: 'tag'; rev: string; label: string }
  | { type: 'stash' }
  /** Edits a remote, or adds one when none is given. */
  | { type: 'remote'; remote?: Remote }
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
  /**
   * Runs a mutating action, reports the outcome and refreshes the data.
   * Network actions run as jobs: this follows the job to its end, and
   * resolves false if it was cancelled.
   */
  run: <K extends ActionName>(action: K, body: ActionBodies[K], opts: RunOptions) => Promise<boolean>
  /** Network operations running in this repository, oldest first, with their progress. */
  jobs: Job[]
  /** Asks the server to stop a running job; run reports how it ended. */
  cancelJob: (id: string) => Promise<void>
  dialog: DialogState | null
  openDialog: (d: DialogState) => void
  closeDialog: () => void
  palette: { open: boolean; prefix: string }
  openPalette: (prefix?: string) => void
  closePalette: () => void
}

const RepoContext = createContext<RepoContextValue | null>(null)

export function useRepo(): RepoContextValue {
  const ctx = useContext(RepoContext)
  if (!ctx) throw new Error('useRepo must be used inside RepoProvider')
  return ctx
}

/**
 * Status doubles as a change detector: when any ref moves (a commit in a
 * terminal, a fetch elsewhere) history is reloaded.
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
  const feedLive = useChangeFeed(repoId)

  const [running, setBusy] = useState<Busy>({})
  const [jobs, setJobs] = useState<ReadonlyMap<string, Job>>(new Map())
  // Aborted when this repository is closed, to stop following its jobs.
  const closed = useRef(new AbortController())
  useEffect(() => {
    const c = new AbortController()
    closed.current = c
    return () => c.abort()
  }, [])
  // Ids of the jobs being followed, so none is followed twice.
  const following = useRef(new Set<string>())

  /** Follows a job to its end, showing its progress meanwhile. */
  const follow = useCallback(
    async (job: Job): Promise<Job> => {
      const track = (j: Job) =>
        setJobs((m) => {
          const next = new Map(m)
          if (j.state === 'running') next.set(j.id, j)
          else next.delete(j.id)
          return next
        })
      following.current.add(job.id)
      track(job)
      try {
        const end = await followJob(repoId, job, track, closed.current.signal)
        track(end)
        return end
      } catch (err) {
        track({ ...job, state: 'failed' })
        throw err
      } finally {
        following.current.delete(job.id)
      }
    },
    [repoId],
  )

  const run = useCallback(
    async <K extends ActionName>(action: K, body: ActionBodies[K], opts: RunOptions) => {
      const signal = closed.current.signal
      setBusy((b) => ({ ...b, [action]: true }))
      try {
        const res: ActionResult | Job = await api.action(repoId, action, body)
        let output = 'output' in res ? res.output : ''
        if (isJobAction(action)) {
          const job = await follow(res as Job)
          if (job.state === 'canceled') return false
          if (job.state === 'failed') throw jobError(job)
          output = job.output
        }
        if (opts.ok) toast.success(opts.ok, opts.showOutput ? output : undefined)
        return true
      } catch (err) {
        if (signal.aborted) return false
        toast.error(opts.fail, err instanceof Error ? err.message : String(err))
        return false
      } finally {
        setBusy((b) => ({ ...b, [action]: false }))
        // Refresh even after a failure: a merge that stopped on conflicts
        // has still changed the working copy.
        if (!signal.aborted) void refreshAfter(qc, repoId, action)
      }
    },
    [qc, repoId, follow],
  )

  // A job started before the page loaded runs on: pick it up, so that it
  // shows and can be cancelled.
  useEffect(() => {
    const signal = closed.current.signal
    api
      .jobs(repoId, signal)
      .then((list) => {
        for (const job of list) {
          if (job.state !== 'running' || following.current.has(job.id)) continue
          const action = job.action as JobAction
          const label = jobLabels[action] ?? job.action
          follow(job)
            .then((end) => {
              if (end.state === 'done') toast.success(`${label} finished`)
              if (end.state === 'failed') toast.error(`${label} failed`, jobError(end).message)
              void refreshAfter(qc, repoId, action)
            })
            .catch(() => {})
        }
      })
      .catch(() => {})
  }, [repoId, follow, qc])

  const cancelJob = useCallback(
    async (id: string) => {
      try {
        await api.cancelJob(repoId, id)
      } catch (err) {
        toast.error('Could not cancel', err instanceof Error ? err.message : String(err))
      }
    },
    [repoId],
  )

  const jobList = useMemo(() => [...jobs.values()], [jobs])
  const busy = useMemo(() => {
    const b: Busy = { ...running }
    for (const job of jobList) b[job.action as ActionName] = true
    return b
  }, [running, jobList])

  const [dialog, setDialog] = useState<DialogState | null>(null)
  const [palette, setPalette] = useState({ open: false, prefix: '' })

  const openPalette = useCallback((prefix = '') => setPalette({ open: true, prefix }), [])
  const closePalette = useCallback(() => setPalette((p) => ({ ...p, open: false })), [])
  const closeDialog = useCallback(() => setDialog(null), [])

  const value = useMemo<RepoContextValue>(
    () => ({
      repoId,
      info: repos.find((r) => r.id === repoId),
      repos,
      busy,
      run,
      jobs: jobList,
      cancelJob,
      dialog,
      openDialog: setDialog,
      closeDialog,
      palette,
      openPalette,
      closePalette,
    }),
    [
      repoId,
      repos,
      busy,
      run,
      jobList,
      cancelJob,
      dialog,
      closeDialog,
      palette,
      openPalette,
      closePalette,
    ],
  )

  return (
    <RepoIdContext.Provider value={repoId}>
      <FeedLiveContext.Provider value={feedLive}>
        <CommitColorsContext.Provider value={commitColors}>
          <RepoContext.Provider value={value}>
            <RefsWatcher />
            {children}
          </RepoContext.Provider>
        </CommitColorsContext.Provider>
      </FeedLiveContext.Provider>
    </RepoIdContext.Provider>
  )
}

/** What each network action is called in messages about its job. */
export const jobLabels: Record<JobAction, string> = { fetch: 'Fetch', pull: 'Pull', push: 'Push' }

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
      /** The history with a commit selected; with `other`, compared with a second one, or as a range with it. */
      history: (commit?: string, q?: string, other?: { vs: string; range: boolean }) => {
        const params = new URLSearchParams()
        if (q) params.set('q', q)
        if (commit) params.set('commit', commit)
        if (other) params.set('vs', other.vs)
        if (other?.range) params.set('range', '1')
        const search = params.toString()
        return `${base}/history${search ? `?${search}` : ''}`
      },
      search: (q: string) => `${base}/history?q=${encodeURIComponent(q)}`,
      diff: (hash: string, path?: string) =>
        `${base}/commit/${hash}${path ? `?path=${encodeURIComponent(path)}` : ''}`,
      /** The compare screen; a side left out is for the user to choose. */
      compare: ({ from, to, mode }: Partial<Compared> = {}, path?: string) => {
        const params = new URLSearchParams()
        if (from) params.set('from', from)
        if (to) params.set('to', to)
        if (mode && mode !== 'merge-base') params.set('mode', mode)
        if (path) params.set('path', path)
        const search = params.toString()
        return `${base}/compare${search ? `?${search}` : ''}`
      },
      changes: (path?: string, staged?: boolean) =>
        `${base}/changes${path ? `?path=${encodeURIComponent(path)}${staged ? '&staged=1' : ''}` : ''}`,
    }
  }, [repoId])
}
