import type {
  ActionResult,
  Commit,
  CommitDetail,
  Comparison,
  DirListing,
  ErrorCode,
  ErrorResponse,
  FileDiff,
  GraphScope,
  InGraph,
  Job,
  Meta,
  OK,
  Refs,
  RepoInfo,
  Status,
  Submodule,
} from './types'
import type { Compared } from '../lib/compare'
import type { ActionBodies, ActionName, JobAction } from './actions'

/** What starting an action answers: a Job for network actions, else the result. */
export type ActionResponse<K extends ActionName> = K extends JobAction ? Job : ActionResult

/**
 * Which diff to load: a file in a commit, against its first parent or the
 * base given, or a file in the working copy.
 */
export type DiffTarget =
  | { commit: string; base?: string; path: string; oldPath?: string }
  | { scope: 'staged' | 'unstaged'; path: string; oldPath?: string }

export class ApiError extends Error {
  status: number
  /** Set when the server classified the failure; see ErrorCode. */
  code?: ErrorCode

  constructor(status: number, message: string, code?: ErrorCode) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch('/api' + path, init)
  } catch {
    throw new ApiError(0, 'Cannot reach the transom server. Is it still running?')
  }
  if (res.status === 401) {
    // The access cookie is gone or the token changed; the server answers a
    // page load with its sign-in form.
    window.location.reload()
    throw new ApiError(401, 'Signed out')
  }
  const data: unknown = await res.json().catch(() => null)
  if (!res.ok) {
    const err = (data ?? {}) as Partial<ErrorResponse>
    throw new ApiError(res.status, err.error ?? `Request failed (${res.status})`, err.code)
  }
  return data as T
}

function post(body: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  }
}

const repoPath = (repo: string, rest: string) => `/repos/${encodeURIComponent(repo)}${rest}`

/** Which refs the history graph follows; see GraphView in internal/git. */
export interface GraphView {
  /** 'auto' leaves it to the server, which picks Refs.defaultScope. */
  scope: GraphScope | 'auto'
  /** Branches, remote branches or tags left out, by full name; a local branch takes the branch it tracks with it. */
  hide: readonly string[]
  /** Branches, remote branches or tags added to the scope, by full name. */
  show: readonly string[]
}

/** Puts a view into a query; with none, the server follows every ref. */
function setView(q: URLSearchParams, view: GraphView | undefined) {
  if (!view) return
  q.set('scope', view.scope)
  for (const name of view.hide) q.append('hide', name)
  for (const ref of view.show) q.append('show', ref)
}

export interface LogParams {
  limit: number
  skip?: number
  /** The refs to follow; every ref when omitted. */
  view?: GraphView
  q?: string
  /** Set to false to search commit metadata only, which is much faster. */
  paths?: boolean
}

export const api = {
  meta: () => request<Meta>('/meta'),
  addRepo: (path: string) => request<RepoInfo>('/repos', post({ path })),
  removeRepo: (repo: string) => request<OK>(repoPath(repo, ''), { method: 'DELETE' }),
  dirs: (path: string, signal?: AbortSignal) =>
    request<DirListing>('/fs?path=' + encodeURIComponent(path), { signal }),

  status: (repo: string, signal?: AbortSignal) => request<Status>(repoPath(repo, '/status'), { signal }),
  refs: (repo: string, signal?: AbortSignal) => request<Refs>(repoPath(repo, '/refs'), { signal }),

  /** URL of the repository's change feed, a stream of Change events; see feed.ts. */
  eventsUrl: (repo: string) => '/api' + repoPath(repo, '/events'),

  log: (repo: string, p: LogParams, signal?: AbortSignal) => {
    const q = new URLSearchParams({ limit: String(p.limit), skip: String(p.skip ?? 0) })
    setView(q, p.view)
    if (p.q) q.set('q', p.q)
    if (p.paths === false) q.set('paths', '0')
    return request<Commit[]>(repoPath(repo, '/log?' + q), { signal })
  },

  commit: (repo: string, rev: string, signal?: AbortSignal) =>
    request<CommitDetail>(repoPath(repo, '/commits/' + encodeURIComponent(rev)), { signal }),

  /** Whether a commit is in the history a view follows. */
  inGraph: (repo: string, rev: string, view: GraphView, signal?: AbortSignal) => {
    const q = new URLSearchParams()
    setView(q, view)
    return request<InGraph>(repoPath(repo, '/commits/' + encodeURIComponent(rev) + '/in-graph?' + q), { signal })
  },

  /** Branches containing a commit. Slow in large repositories, hence separate. */
  commitBranches: (repo: string, rev: string, signal?: AbortSignal) =>
    request<string[]>(repoPath(repo, '/commits/' + encodeURIComponent(rev) + '/branches'), { signal }),

  /** What differs between two branches, tags or commits. */
  compare: (repo: string, { from, to, mode = 'merge-base' }: Compared, signal?: AbortSignal) =>
    request<Comparison>(repoPath(repo, '/compare?' + new URLSearchParams({ from, to, mode })), { signal }),

  diff: (
    repo: string,
    target: DiffTarget,
    opts: { ignoreWhitespace?: boolean; full?: boolean },
    signal?: AbortSignal,
  ) => {
    const q = new URLSearchParams({ path: target.path })
    if ('commit' in target) {
      q.set('commit', target.commit)
      if (target.base) q.set('base', target.base)
    } else q.set('scope', target.scope)
    if (target.oldPath) q.set('oldPath', target.oldPath)
    if (opts.ignoreWhitespace) q.set('w', '1')
    if (opts.full) q.set('full', '1')
    return request<FileDiff>(repoPath(repo, '/diff?' + q), { signal })
  },

  /** Every submodule, and what is checked out in each. */
  submodules: (repo: string, signal?: AbortSignal) => request<Submodule[]>(repoPath(repo, '/submodules'), { signal }),

  action: <K extends ActionName>(repo: string, name: K, body: ActionBodies[K]) =>
    request<ActionResponse<K>>(repoPath(repo, '/' + name), post(body)),

  /** The repository's jobs, running and recently finished, oldest first. */
  jobs: (repo: string, signal?: AbortSignal) => request<Job[]>(repoPath(repo, '/jobs'), { signal }),

  /**
   * A job's state. Given since, the server waits (for a while) until the
   * job's version is past it, so following a job needs no polling interval.
   */
  job: (repo: string, id: string, since?: number, signal?: AbortSignal) =>
    request<Job>(
      repoPath(repo, '/jobs/' + encodeURIComponent(id) + (since === undefined ? '' : `?since=${since}`)),
      { signal },
    ),

  /** Cancels a job; answers once git has stopped, or with the job still running if it is slow to. */
  cancelJob: (repo: string, id: string) =>
    request<Job>(repoPath(repo, '/jobs/' + encodeURIComponent(id)), { method: 'DELETE' }),
}
