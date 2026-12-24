import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import type { JobAction } from '../api/actions'
import type { Job } from '../api/types'
import { plural, relativeDate, stateLabel } from '../lib/format'
import { describeUpstream } from '../lib/upstream'
import { useHeadColor } from '../lanes'
import { useRefs, useStatus } from '../queries'
import { useRepo, useRepoLinks } from '../repo'
import { Icon } from './Icon'

const jobVerbs: Record<JobAction, string> = { fetch: 'Fetching', pull: 'Pulling', push: 'Pushing' }

/** A running network operation: what git last reported, and a way to stop it. */
function JobProgress({ job, onCancel }: { job: Job; onCancel: () => void }) {
  const [cancelling, setCancelling] = useState(false)
  const verb = jobVerbs[job.action as JobAction] ?? job.action
  return (
    <span className="inline-flex min-w-0 items-center gap-2 text-text" role="status">
      <Icon name="spinner" size={12} />
      <span>{verb}…</span>
      {job.percent !== undefined && (
        <progress className="job-progress" max={100} value={job.percent} aria-label={`${verb} progress`} />
      )}
      {job.progress && (
        <span className="mono max-w-[32vw] truncate text-label text-muted" title={job.progress}>
          {job.progress}
        </span>
      )}
      <button
        className="rounded px-1.5 text-muted hover:bg-hover hover:text-text disabled:opacity-60"
        disabled={cancelling}
        onClick={() => {
          setCancelling(true)
          onCancel()
        }}
      >
        {cancelling ? 'Cancelling…' : 'Cancel'}
      </button>
    </span>
  )
}

/** Re-renders once a minute so relative times stay current. */
function useMinuteTick() {
  const [, setTick] = useState(0)
  useEffect(() => {
    const t = window.setInterval(() => setTick((n) => n + 1), 60_000)
    return () => window.clearInterval(t)
  }, [])
}

export function StatusBar() {
  const status = useStatus()
  const refs = useRefs()
  const headColor = useHeadColor()
  const links = useRepoLinks()
  const { jobs, cancelJob } = useRepo()
  useMinuteTick()

  const changes = status?.files.length ?? 0
  // Status names an upstream that is gone like any other; only the refs tell.
  const gone = refs?.branches.find((b) => b.name === status?.branch)?.gone
  const remote = refs?.remotes.find((r) => r.name === 'origin') ?? refs?.remotes[0]

  return (
    <footer className="flex min-h-[30px] flex-wrap items-center gap-4 border-t border-line bg-panel px-4 text-small text-muted">
      <span className="inline-flex items-center gap-1.5 text-text">
        <span className="dot" style={{ background: headColor, width: 7, height: 7 }} />
        <span className="mono text-label">
          {status?.detached ? `detached at ${status.head.slice(0, 7)}` : status?.branch || '…'}
        </span>
      </span>
      {status?.upstream ? (
        <span className={gone ? undefined : 'mono text-label'} title={describeUpstream({ ...status, gone })}>
          {gone ? 'upstream gone' : `↑${status.ahead} ↓${status.behind}`}
        </span>
      ) : (
        status && !status.detached && <span>not published</span>
      )}
      <Link to={links.changes()} className="text-muted no-underline hover:text-text">
        {changes === 0 ? 'Working copy clean' : plural(changes, 'uncommitted change')}
      </Link>
      {status?.state && (
        <Link to={links.changes()} className="font-medium text-del no-underline">
          {stateLabel(status.state)}
        </Link>
      )}
      {jobs.map((job) => (
        <JobProgress key={job.id} job={job} onCancel={() => void cancelJob(job.id)} />
      ))}
      <span className="ml-auto">
        {status?.lastFetch ? `Fetched ${relativeDate(status.lastFetch)}` : remote ? 'Never fetched' : ''}
      </span>
      {remote && (
        <span className="mono max-w-[40vw] truncate text-label">
          {remote.name} · {remote.url}
        </span>
      )}
    </footer>
  )
}
