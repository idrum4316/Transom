import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import { plural, relativeDate } from '../lib/format'
import { useHeadColor } from '../lanes'
import { useRefs, useStatus } from '../queries'
import { useRepoLinks } from '../repo'

const stateLabel: Record<string, string> = {
  merge: 'Merge in progress',
  rebase: 'Rebase in progress',
  'cherry-pick': 'Cherry-pick in progress',
  revert: 'Revert in progress',
  bisect: 'Bisect in progress',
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
  useMinuteTick()

  const changes = status?.files.length ?? 0
  const remote = refs?.remotes.find((r) => r.name === 'origin') ?? refs?.remotes[0]

  return (
    <footer className="flex min-h-[30px] flex-wrap items-center gap-4 border-t border-line bg-panel px-4 text-xs text-muted">
      <span className="inline-flex items-center gap-1.5 text-text">
        <span className="dot" style={{ background: headColor, width: 7, height: 7 }} />
        <span className="mono text-[11.5px]">
          {status?.detached ? `detached at ${status.head.slice(0, 7)}` : status?.branch || '…'}
        </span>
      </span>
      {status?.upstream ? (
        <span className="mono text-[11.5px]" title={`Compared with ${status.upstream}`}>
          ↑{status.ahead} ↓{status.behind}
        </span>
      ) : (
        status && !status.detached && <span>not published</span>
      )}
      <Link to={links.changes()} className="text-muted no-underline hover:text-text">
        {changes === 0 ? 'Working copy clean' : plural(changes, 'uncommitted change')}
      </Link>
      {status?.state && (
        <Link to={links.changes()} className="font-medium text-del no-underline">
          {stateLabel[status.state] ?? status.state}
        </Link>
      )}
      <span className="ml-auto">
        {status?.lastFetch ? `Fetched ${relativeDate(status.lastFetch)}` : remote ? 'Never fetched' : ''}
      </span>
      {remote && (
        <span className="mono max-w-[40vw] truncate text-[11.5px]">
          {remote.name} · {remote.url}
        </span>
      )}
    </footer>
  )
}
