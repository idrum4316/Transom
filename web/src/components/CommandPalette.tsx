import { keepPreviousData, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { Dialog, VisuallyHidden } from 'radix-ui'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import { useActions } from '../actions'
import { api } from '../api/client'
import type { Commit, CommitDetail } from '../api/types'
import { sortBranches, tint } from '../lib/colors'
import { relativeDate, shortHash, splitPath } from '../lib/format'
import { commitColors, keys, useRepo, useRepoLinks } from '../repo'
import { setPrefs, type Theme } from '../state/prefs'
import { modKey } from './Header'
import { Icon, type IconName } from './Icon'

type Group = 'Branches' | 'Commands' | 'Commits'

interface Item {
  id: string
  group: Group
  /** Text the query is matched against. */
  text: string
  render: (query: string) => ReactNode
  /** Shown at the right edge while the item is active. */
  verb?: string
  /** Static content at the right edge. */
  trailing?: ReactNode
  /** Tint of the active row; defaults to the current branch's colour. */
  color?: string
  run: (opts: { newTab: boolean }) => void
}

const modes: { prefix: string; label: string; group: Group }[] = [
  { prefix: '>', label: 'commands', group: 'Commands' },
  { prefix: '@', label: 'branches', group: 'Branches' },
  { prefix: '#', label: 'commits', group: 'Commits' },
]

const LIMITS: Record<Group, number> = { Branches: 4, Commands: 6, Commits: 5 }

/** Wraps the first occurrence of query in <mark>. */
function Highlight({ text, query }: { text: string; query: string }) {
  const i = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1
  if (i < 0) return <>{text}</>
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + query.length)}</mark>
      {text.slice(i + query.length)}
    </>
  )
}

/** Lower is better; -1 means no match. Prefix and word-start matches rank first. */
function score(text: string, query: string): number {
  if (!query) return 0
  const i = text.toLowerCase().indexOf(query.toLowerCase())
  if (i < 0) return -1
  if (i === 0) return 0
  return /[\s/._-]/.test(text[i - 1]) ? 1 : 2
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(value), ms)
    return () => window.clearTimeout(t)
  }, [value, ms])
  return debounced
}

export function CommandPalette() {
  const { palette, closePalette } = useRepo()
  return (
    <Dialog.Root open={palette.open} onOpenChange={(open) => !open && closePalette()}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-24 left-1/2 z-[41] w-[min(680px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-[14px] border border-line bg-panel2 shadow-(--shadow) outline-none"
        >
          <VisuallyHidden.Root>
            <Dialog.Title>Command palette</Dialog.Title>
          </VisuallyHidden.Root>
          <PaletteBody initial={palette.prefix} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function PaletteBody({ initial }: { initial: string }) {
  const { repoId, refs, status, colorOf, headColor, closePalette, openDialog } = useRepo()
  const actions = useActions()
  const links = useRepoLinks()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [params] = useSearchParams()

  const [input, setInput] = useState(initial)
  const mode = modes.find((m) => input.startsWith(m.prefix))
  const query = (mode ? input.slice(1) : input).trim()
  const searchText = useDebounced(query, 160)

  const selectedHash = params.get('commit') ?? status?.head ?? ''
  const branch = status?.branch ?? ''

  const found = useQuery({
    queryKey: ['repo', repoId, 'palette', searchText],
    // Metadata only: finding commits by file path is too slow to run per keystroke.
    queryFn: ({ signal }) => api.log(repoId, { limit: 12, q: searchText, paths: false }, signal),
    enabled: searchText.length >= 2 && (!mode || mode.group === 'Commits'),
    placeholderData: keepPreviousData,
    staleTime: 30_000,
  })

  // True once the server's answer for exactly this query has arrived. Until
  // then commits are matched locally, like everything else.
  const fromServer = searchText.length >= 2 && searchText === query && !!found.data && !found.isPlaceholderData

  const items = useMemo(() => {
    const open = (url: string, newTab: boolean) => (newTab ? window.open(url, '_blank') : navigate(url))
    const list: Item[] = []

    // Branches
    for (const b of sortBranches(refs?.branches ?? [], refs?.defaultBranch ?? '')) {
      const color = colorOf(b.name)
      const [dir, name] = splitPath(b.name)
      const sync = [b.ahead > 0 && `↑${b.ahead}`, b.behind > 0 && `↓${b.behind}`].filter(Boolean).join(' ')
      list.push({
        id: `b:${b.name}`,
        group: 'Branches',
        text: b.name,
        color,
        verb: b.current ? 'Show' : 'Switch',
        render: (q) => (
          <>
            <span className="dot" style={{ background: color }} />
            <span className="mono truncate text-[13px]">
              <BranchName dir={dir} name={name} full={b.name} query={q} />
            </span>
            {b.current && (
              <span className="ref" style={{ color, boxShadow: `inset 0 0 0 1px ${tint(color, 40)}` }}>
                current{sync && ` · ${sync}`}
              </span>
            )}
          </>
        ),
        trailing: !b.current && sync ? <span className="mono text-xs text-muted">{sync}</span> : undefined,
        run: ({ newTab }) => {
          if (newTab || b.current) open(links.history(b.hash), newTab)
          else void actions.checkoutBranch(b.name)
        },
      })
    }
    for (const remote of refs?.remotes ?? []) {
      for (const b of remote.branches) {
        const color = colorOf(b.name)
        const [dir, name] = splitPath(b.name)
        list.push({
          id: `r:${b.name}`,
          group: 'Branches',
          text: b.name,
          color,
          verb: 'Check out',
          render: (q) => (
            <>
              <Icon name="cloud" style={{ color }} />
              <span className="mono truncate text-[13px]">
                <BranchName dir={dir} name={name} full={b.name} query={q} />
              </span>
            </>
          ),
          trailing: <span className="text-xs text-muted">remote</span>,
          run: ({ newTab }) => {
            if (newTab) open(links.history(b.hash), true)
            else void actions.checkoutRemote(b.name)
          },
        })
      }
    }

    // Commands
    const command = (id: string, icon: IconName, text: string, run: () => void, render?: (q: string) => ReactNode) =>
      list.push({
        id: `c:${id}`,
        group: 'Commands',
        text,
        render: (q) => (
          <>
            <Icon name={icon} className="text-muted" />
            <span className="truncate">{render ? render(q) : <Highlight text={text} query={q} />}</span>
          </>
        ),
        run,
      })
    const short = shortHash(selectedHash)
    const onto = branch || 'HEAD'

    if (status?.state) {
      command('continue', 'check', `Continue ${status.state}`, () => actions.resolve('continue', status.state))
      command('abort', 'x', `Abort ${status.state}`, () => actions.resolve('abort', status.state))
    }
    command('fetch', 'fetch', 'Fetch all remotes', () => void actions.fetch())
    command('pull', 'pull', 'Pull', () => void actions.pull())
    command('push', 'push', status?.upstream ? 'Push' : 'Publish branch', () => void actions.push())
    command('checkout-branch', 'branch', 'Checkout branch…', () => setInput('@'))
    command('new-branch', 'plus', 'Create branch…', () => actions.createBranch())
    command('commit', 'edit', 'Commit changes…', () => navigate(links.changes()))
    command('stage-all', 'plus', 'Stage all changes', () => void actions.stageAll())
    command('unstage-all', 'minus', 'Unstage all changes', () => void actions.unstageAll())
    command('stash', 'stash', 'Stash changes…', () => actions.stash())
    if (refs?.stashes[0]) {
      const latest = refs.stashes[0]
      command('stash-pop', 'stash', 'Pop latest stash', () => void actions.stashPop(latest))
    }
    if (selectedHash && selectedHash !== 'wip') {
      const subject = cachedSubject(qc, repoId, selectedHash)
      command('checkout-commit', 'commit', `Checkout commit ${short} (detached HEAD)`, () =>
        void actions.checkoutCommit(selectedHash),
      )
      command(
        'cherry-pick',
        'cherry',
        `Cherry-pick ${short} onto ${onto}…`,
        () => actions.cherryPick(selectedHash, subject),
        (q) => (
          <>
            <Highlight text="Cherry-pick " query={q} />
            <span className="mono text-[12.5px]" style={{ color: headColor }}>
              {short}
            </span>{' '}
            <Highlight text={`onto ${onto}…`} query={q} />
          </>
        ),
      )
      command('revert', 'undo', `Revert ${short}…`, () => actions.revert(selectedHash, subject))
      command('branch-here', 'plus', `Create branch at ${short}…`, () => actions.createBranch(selectedHash, short))
      command('reset', 'reset', `Reset ${onto} to ${short}…`, () => actions.reset(selectedHash, subject))
      command('copy-hash', 'copy', `Copy hash of ${short}`, () => void actions.copy(selectedHash, 'commit hash'))
    }
    command('pull-rebase', 'pull', 'Pull with rebase', () => void actions.pull('rebase'))
    command('pull-ff', 'pull', 'Pull, fast-forward only', () => void actions.pull('ff-only'))
    command('force-push', 'push', 'Force push (with lease)…', () => actions.forcePush())
    command('history', 'branch', 'Go to history', () => navigate(links.history()))
    command('changes', 'edit', 'Go to working copy', () => navigate(links.changes()))
    command('open-repo', 'folder', 'Open repository…', () => openDialog({ type: 'open-repo' }))
    for (const theme of ['gray', 'dark', 'light'] satisfies Theme[]) {
      command(`theme-${theme}`, 'theme', `Theme: ${theme[0].toUpperCase()}${theme.slice(1)}`, () => setPrefs({ theme }))
    }

    // Commits: server-side search once there is a query, otherwise the most
    // recent ones already loaded for the history view.
    const commits = fromServer && found.data ? found.data : recentCommits(qc, repoId)
    for (const c of commits) {
      const color = commitColors.get(c.hash)
      list.push({
        id: `k:${c.hash}`,
        group: 'Commits',
        text: `${c.subject} ${c.hash} ${c.author}`,
        color,
        verb: 'Show',
        render: (q) => (
          <>
            {c.parents.length > 1 ? (
              <Icon name="merge" style={{ color: color ?? 'var(--muted)' }} />
            ) : (
              <span className="dot" style={{ background: color ?? 'var(--muted)' }} />
            )}
            <span className={`msg${c.parents.length > 1 ? ' text-muted' : ''}`}>
              <Highlight text={c.subject} query={q} />
            </span>
          </>
        ),
        trailing: (
          <span className="mono flex-none text-xs text-muted">
            {shortHash(c.hash)} · {relativeDate(c.date)}
          </span>
        ),
        run: ({ newTab }) => open(links.history(c.hash), newTab),
      })
    }
    return list
  }, [refs, status, colorOf, headColor, actions, links, navigate, qc, repoId, selectedHash, branch, fromServer, found.data, openDialog])

  // Filter, rank within each group, and cap groups unless a mode narrows to one.
  const visible = useMemo(() => {
    const out: Item[] = []
    for (const group of ['Branches', 'Commands', 'Commits'] as const) {
      if (mode && mode.group !== group) continue
      // Server results already match on author, hash or path; keep them all.
      const ranked = items
        .filter((it) => it.group === group)
        .map((it, order) => ({ it, s: group === 'Commits' && fromServer ? 0 : score(it.text, query), order }))
        .filter((x) => x.s >= 0)
        .sort((a, b) => a.s - b.s || a.order - b.order)
      const limit = mode ? 50 : query ? LIMITS[group] : group === 'Commits' ? 0 : LIMITS[group]
      out.push(...ranked.slice(0, limit).map((x) => x.it))
    }
    return out
  }, [items, mode, query, fromServer])

  // The active row belongs to one query; typing starts again from the top.
  const [activeRow, setActiveRow] = useState({ input, index: 0 })
  const setActive = (index: number) => setActiveRow({ input, index })
  const current = Math.min(activeRow.input === input ? activeRow.index : 0, visible.length - 1)
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [current])

  function run(item: Item, newTab: boolean) {
    // "Checkout branch…" only switches mode; everything else is done.
    if (item.id !== 'c:checkout-branch') closePalette()
    item.run({ newTab })
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive(visible.length ? (current + 1) % visible.length : 0)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive(visible.length ? (current - 1 + visible.length) % visible.length : 0)
    } else if (e.key === 'Enter' && visible[current]) {
      e.preventDefault()
      run(visible[current], e.metaKey || e.ctrlKey)
    }
  }

  return (
    <>
      <div className="flex h-[60px] items-center gap-3 border-b border-line px-[18px]">
        <Icon name="search" size={18} className="text-muted" />
        <input
          role="combobox"
          aria-label="Command or search"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={visible[current] ? `palette-${current}` : undefined}
          autoFocus
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Search branches, commands and commits"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 border-0 bg-transparent text-[17px] text-text outline-0 placeholder:text-muted"
          style={{ caretColor: headColor }}
        />
        <span className="hidden gap-1.5 sm:inline-flex">
          {modes.map((m) => (
            <button
              key={m.prefix}
              className="kbd px-2"
              style={mode === m ? { color: 'var(--text)' } : undefined}
              aria-pressed={mode === m}
              onClick={() => setInput(mode === m ? query : m.prefix + query)}
            >
              {m.prefix} {m.label}
            </button>
          ))}
        </span>
      </div>

      <div ref={listRef} id="palette-list" role="listbox" className="max-h-[min(56vh,480px)] overflow-y-auto px-2 pt-1 pb-2">
        {visible.length === 0 && (
          <p className="m-0 px-3 py-6 text-center text-[13px] text-muted">
            {found.isFetching ? 'Searching…' : 'Nothing matches.'}
          </p>
        )}
        {visible.map((item, i) => (
          <div key={item.id}>
            {(i === 0 || visible[i - 1].group !== item.group) && <p className="pg">{item.group}</p>}
            <div
              id={`palette-${i}`}
              role="option"
              aria-selected={i === current}
              className="pr"
              style={i === current ? { background: tint(item.color ?? headColor, 14) } : undefined}
              onMouseMove={() => i !== current && setActive(i)}
              onClick={(e) => run(item, e.metaKey || e.ctrlKey)}
            >
              {item.render(query)}
              <span className="ml-auto inline-flex flex-none items-center gap-2 pl-2">
                {item.trailing}
                {i === current && item.verb && (
                  <span className="inline-flex items-center gap-1 text-xs text-muted">
                    {item.verb}
                    <span className="kbd">↵</span>
                  </span>
                )}
              </span>
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-4 border-t border-line px-[18px] py-2.5 text-xs text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="kbd">↑</span>
          <span className="kbd">↓</span>Navigate
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="kbd">↵</span>Open
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="kbd">{modKey}</span>
          <span className="kbd">↵</span>Open in new tab
        </span>
        <button className="ml-auto inline-flex min-h-7 items-center gap-1.5 hover:text-text" onClick={closePalette}>
          <span className="kbd">esc</span>Close
        </button>
      </div>
    </>
  )
}

/** A branch name with its directory part muted, highlighted as one string. */
function BranchName({ dir, name, full, query }: { dir: string; name: string; full: string; query: string }) {
  const i = query ? full.toLowerCase().indexOf(query.toLowerCase()) : -1
  // A match that straddles the slash is highlighted across the whole name.
  if (i >= 0 && i < dir.length && i + query.length > dir.length) return <Highlight text={full} query={query} />
  return (
    <>
      <span className="text-muted">
        <Highlight text={dir} query={query} />
      </span>
      {i >= dir.length || i < 0 ? <Highlight text={name} query={query} /> : name}
    </>
  )
}

type QueryClient = ReturnType<typeof useQueryClient>

/** The newest commits already loaded for the history view. */
function recentCommits(qc: QueryClient, repoId: string): Commit[] {
  const data = qc.getQueryData<InfiniteData<Commit[]>>(keys.log(repoId, [], ''))
  return data?.pages[0]?.slice(0, 30) ?? []
}

/** Subject of a commit if it has been loaded, for confirmation dialogs. */
function cachedSubject(qc: QueryClient, repoId: string, hash: string): string {
  const detail = qc.getQueryData<CommitDetail>(keys.commit(repoId, hash))
  return detail?.subject ?? recentCommits(qc, repoId).find((c) => c.hash === hash)?.subject ?? shortHash(hash)
}
