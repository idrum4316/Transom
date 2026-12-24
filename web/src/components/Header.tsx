import { useEffect, useRef, useState } from 'react'
import { Link, useMatch, useNavigate, useSearchParams } from 'react-router'
import { useActions } from '../actions'
import { api } from '../api/client'
import { useHeadColor } from '../lanes'
import { paletteKey } from '../lib/platform'
import { useRefreshMeta, useRefs, useStatus } from '../queries'
import { repoUrl, useRepo, useRepoLinks } from '../repo'
import { toggleTheme, usePrefs } from '../state/prefs'
import { toast } from '../state/toast'
import { useHistoryLink } from './history/useHistoryLink'
import { Icon, type IconName } from './Icon'
import { Dropdown, type MenuEntry } from './Menu'

function ToolButton({
  icon,
  label,
  busy,
  badge,
  primary,
  disabled,
  title,
  onClick,
}: {
  icon: IconName
  label: string
  busy?: boolean
  badge?: number
  primary?: boolean
  disabled?: boolean
  title?: string
  onClick: () => void
}) {
  return (
    <button className={`tb${primary ? ' tb-primary' : ''}`} onClick={onClick} disabled={busy || disabled} title={title}>
      <Icon name={busy ? 'spinner' : icon} />
      {label}
      {badge ? <span className="tb-badge">{badge}</span> : null}
    </button>
  )
}

function SearchBox() {
  const links = useRepoLinks()
  const navigate = useNavigate()
  const { openPalette } = useRepo()
  const onHistory = useMatch('/r/:repoId/history') !== null
  const [params] = useSearchParams()
  const q = onHistory ? (params.get('q') ?? '') : ''
  const [text, setText] = useState(q)
  const input = useRef<HTMLInputElement>(null)

  // Follow the URL when it changes from elsewhere (back button, palette).
  const [seenQ, setSeenQ] = useState(q)
  if (q !== seenQ) {
    setSeenQ(q)
    setText(q)
  }

  useEffect(() => {
    if (text === q) return
    const t = window.setTimeout(() => {
      navigate(text ? links.search(text) : links.history(), { replace: onHistory })
    }, 250)
    return () => window.clearTimeout(t)
    // Only typing should schedule a navigation.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [text])

  // "/" jumps to search, as on most code hosts.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
      if (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return
      e.preventDefault()
      input.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <div className="flex h-[38px] min-w-[200px] flex-[0_1_300px] items-center gap-2 rounded-lg border border-line bg-bg px-3 text-muted focus-within:border-muted">
      <Icon name="search" />
      <input
        ref={input}
        type="search"
        aria-label="Search history"
        placeholder="Search commits, files, authors"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && (setText(''), input.current?.blur())}
        className="min-w-0 flex-1 border-0 bg-transparent text-body text-text outline-0 placeholder:text-muted [&::-webkit-search-cancel-button]:hidden"
      />
      <button
        className="mono rounded bg-chip px-1.5 py-0.5 text-label text-muted hover:text-text"
        aria-label="Open command palette"
        onClick={() => openPalette()}
      >
        {paletteKey}
      </button>
    </div>
  )
}

function ThemeToggle() {
  const light = usePrefs().theme === 'light'
  const label = light ? 'Switch to dark mode' : 'Switch to light mode'
  return (
    <button className="tb w-[38px] justify-center px-0" aria-label={label} title={label} onClick={toggleTheme}>
      <Icon name={light ? 'moon' : 'sun'} />
    </button>
  )
}

/** The screens of the repository, on every one of them; a commit's diff belongs to the history. */
function ScreenTabs() {
  const links = useRepoLinks()
  const history = useHistoryLink()
  const changes = useStatus()?.files.length ?? 0
  const screen = useMatch('/r/:repoId/:screen/*')?.params.screen
  const current = (name: string) => (screen === name ? 'page' : undefined)
  return (
    <nav aria-label="Screens" className="flex gap-0.5">
      <Link className="tab" to={history} aria-current={screen === 'commit' ? 'true' : current('history')}>
        History
      </Link>
      <Link className="tab" to={links.changes()} aria-current={current('changes')}>
        Changes
        {changes > 0 && <span className="cnt">{changes}</span>}
      </Link>
      <Link className="tab" to={links.compare()} aria-current={current('compare')}>
        Compare
      </Link>
    </nav>
  )
}

export function Header() {
  const { info, repos, repoId, busy, openDialog, openPalette } = useRepo()
  const status = useStatus()
  const refs = useRefs()
  const headColor = useHeadColor()
  const actions = useActions()
  const navigate = useNavigate()
  const refreshMeta = useRefreshMeta()

  const repoEntries = (): MenuEntry[] => [
    { heading: 'Repositories' },
    ...repos.map(
      (r): MenuEntry => ({
        label: r.name,
        hint: r.path,
        checked: r.id === repoId,
        onSelect: () => navigate(repoUrl(r.id)),
      }),
    ),
    'separator',
    { label: 'Open repository…', icon: 'folder', onSelect: () => openDialog({ type: 'open-repo' }) },
    {
      label: `Remove ${info?.name ?? 'this repository'} from the list`,
      icon: 'x',
      onSelect: async () => {
        try {
          await api.removeRepo(repoId)
          await refreshMeta()
          navigate('/')
        } catch (err) {
          toast.error('Could not remove repository', err instanceof Error ? err.message : String(err))
        }
      },
    },
  ]

  const branchLabel = status?.detached ? `detached at ${status.head.slice(0, 7)}` : status?.branch || '…'
  const noUpstream = !!status && !status.detached && !status.upstream
  // Until refs load, assume there is a remote rather than flash disabled buttons.
  const noRemote = refs !== undefined && refs.remotes.length === 0
  const remoteHint = noRemote ? 'This repository has no remote' : undefined

  return (
    <header className="flex-none border-b border-line bg-panel">
      <div className="flex flex-wrap items-center gap-2.5 border-b border-line px-4 py-2">
        <Dropdown
          entries={repoEntries}
          trigger={
            <button className="tb" aria-label="Switch repository">
              <Icon name="folder" />
              <span className="max-w-[220px] truncate font-semibold">{info?.name ?? repoId}</span>
              <Icon name="chevron-down" className="text-muted" />
            </button>
          }
        />
        <ScreenTabs />
        <div className="flex-[1_1_20px]" />
        <SearchBox />
        <ThemeToggle />
      </div>
      <div role="group" aria-label="Repository actions" className="flex flex-wrap items-center gap-2.5 px-4 py-2">
        <button className="tb" aria-label="Switch branch" onClick={() => openPalette('@')}>
          <span className="dot" style={{ background: headColor }} />
          <span className="mono max-w-[280px] truncate text-small">{branchLabel}</span>
          {status && status.ahead > 0 && (
            <span className="mono text-label" style={{ color: headColor }}>
              ↑{status.ahead}
            </span>
          )}
          {status && status.behind > 0 && (
            <span className="mono text-label" style={{ color: headColor }}>
              ↓{status.behind}
            </span>
          )}
          <Icon name="chevron-down" className="text-muted" />
        </button>

        <div className="mx-1 h-6 w-px bg-line" />

        <div className="flex flex-wrap gap-1.5">
          <ToolButton
            icon="fetch"
            label="Fetch"
            busy={busy.fetch}
            disabled={noRemote}
            title={remoteHint}
            onClick={actions.fetch}
          />
          <ToolButton
            icon="pull"
            label="Pull"
            busy={busy.pull}
            badge={status?.behind}
            primary={!!status && status.behind > 0 && status.ahead === 0}
            disabled={noRemote}
            title={remoteHint}
            onClick={() => actions.pull()}
          />
          <ToolButton
            icon="push"
            label={noUpstream && !noRemote ? 'Publish' : 'Push'}
            busy={busy.push}
            badge={status?.ahead}
            primary={!noRemote && !!status && (status.ahead > 0 || noUpstream)}
            disabled={noRemote}
            title={remoteHint ?? (noUpstream ? 'Push this branch and set its upstream' : undefined)}
            onClick={actions.push}
          />
          <ToolButton icon="branch" label="Branch" onClick={() => actions.createBranch()} />
          <ToolButton icon="stash" label="Stash" busy={busy.stash} onClick={actions.stash} />
        </div>
      </div>
    </header>
  )
}
