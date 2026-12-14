import { useQuery } from '@tanstack/react-query'
import { Component, useEffect, type ReactNode } from 'react'
import { Link, Navigate, Outlet, Route, Routes, useParams } from 'react-router'
import { api } from './api/client'
import { ChangesScreen } from './components/ChangesScreen'
import { CommandPalette } from './components/CommandPalette'
import { Dialogs } from './components/Dialogs'
import { DiffScreen } from './components/DiffScreen'
import { Header } from './components/Header'
import { HistoryScreen } from './components/HistoryScreen'
import { OpenRepoForm } from './components/OpenRepoForm'
import { StatusBar } from './components/StatusBar'
import { keys, RepoProvider, useRepo } from './repo'
import { Toaster } from './state/toast'

const LAST_REPO = 'transom.lastRepo'

function useMeta() {
  return useQuery({ queryKey: keys.meta, queryFn: api.meta, staleTime: 60_000 })
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="grid h-full place-items-center bg-bg p-4 text-text">
      <div className="w-[min(460px,100%)]">{children}</div>
    </div>
  )
}

/** "/" — go to a repository, or offer to open one. */
function Home() {
  const meta = useMeta()
  if (meta.isPending) return <Centered>Loading…</Centered>
  if (meta.isError) return <Centered>Could not reach the transom server: {meta.error.message}</Centered>

  const { repos, defaultRepo } = meta.data
  const last = localStorage.getItem(LAST_REPO)
  // The repository transom was started in wins, then the one used last.
  const target =
    repos.find((r) => r.id === defaultRepo) ?? repos.find((r) => r.id === last) ?? repos[repos.length - 1]
  if (target) return <Navigate to={`/r/${encodeURIComponent(target.id)}/history`} replace />

  return (
    <Centered>
      <div className="rounded-[14px] border border-line bg-panel2 p-5">
        <h1 className="m-0 text-[17px] font-semibold">Open a repository</h1>
        <p className="mt-2 mb-4 text-[13px] leading-relaxed text-muted">
          transom was not started inside a git repository. Pick one on the server to get going.
        </p>
        <OpenRepoForm />
      </div>
    </Centered>
  )
}

/** Header, the current screen, status bar, and the overlays above them. */
function Shell() {
  const { openPalette, closePalette, palette } = useRepo()

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (palette.open) closePalette()
        else openPalette()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [openPalette, closePalette, palette.open])

  return (
    <div className="flex h-full flex-col bg-bg text-text">
      <Header />
      <div className="flex min-h-0 flex-1">
        <Outlet />
      </div>
      <StatusBar />
      <CommandPalette />
      <Dialogs />
    </div>
  )
}

function RepoRoute() {
  const { repoId = '' } = useParams()
  const meta = useMeta()

  const known = meta.data?.repos.some((r) => r.id === repoId)
  useEffect(() => {
    if (!known) return
    localStorage.setItem(LAST_REPO, repoId)
    const name = meta.data?.repos.find((r) => r.id === repoId)?.name
    document.title = name ? `${name} — transom` : 'transom'
  }, [known, repoId, meta.data])

  if (meta.isPending) return <Centered>Loading…</Centered>
  if (meta.isError) return <Centered>Could not reach the transom server: {meta.error.message}</Centered>
  if (!known) {
    return (
      <Centered>
        <p className="m-0 text-muted">
          No repository named <span className="mono text-text">{repoId}</span> is open here.{' '}
          <Link to="/" className="text-text">
            Choose another
          </Link>
        </p>
      </Centered>
    )
  }
  // Keyed so switching repositories starts from a clean slate.
  return (
    <RepoProvider key={repoId} repoId={repoId} repos={meta.data.repos}>
      <Shell />
    </RepoProvider>
  )
}

/** Shows what went wrong instead of a blank page when rendering throws. */
class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <Centered>
        <div className="rounded-[14px] border border-line bg-panel2 p-5">
          <h1 className="m-0 text-[17px] font-semibold">Something broke in the interface</h1>
          <p className="mt-2 mb-3 text-[13px] leading-relaxed text-muted">
            Your repository is untouched. Reloading usually recovers.
          </p>
          <pre className="mono m-0 mb-4 max-h-40 overflow-auto text-[11.5px] whitespace-pre-wrap text-del">
            {error.message}
          </pre>
          <button className="tb tb-primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </Centered>
    )
  }
}

export function App() {
  return (
    <ErrorBoundary>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/r/:repoId" element={<RepoRoute />}>
          <Route index element={<Navigate to="history" replace />} />
          <Route path="history" element={<HistoryScreen />} />
          <Route path="commit/:hash" element={<DiffScreen />} />
          <Route path="changes" element={<ChangesScreen />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <Toaster />
    </ErrorBoundary>
  )
}
