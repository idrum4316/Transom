import { useCallback, useMemo, type ReactNode } from 'react'
import { useNavigate, useSearchParams } from 'react-router'
import {
  branchCommands as bc,
  commitCommands as cc,
  remoteCommands as rmc,
  repoCommands as rc,
  useRepoCtx,
  type Command,
  type CommitCtx,
} from '../../commands'
import { useColorOf, useCommitColors, useHeadColor } from '../../lanes'
import { sortBranches, tint } from '../../lib/colors'
import { relativeDate, shortHash, splitPath } from '../../lib/format'
import { useCommit, usePaletteSearch, useRecentCommits, useRefs, useStatus } from '../../queries'
import { useRepo, useRepoLinks } from '../../repo'
import { setPrefs, toggleTheme, type Theme } from '../../state/prefs'
import { Icon, type IconName } from '../Icon'
import { WIP } from '../history/useHistoryRows'

export type Group = 'Branches' | 'Commands' | 'Commits'

export interface Item {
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

/** Id of the item that only switches the palette to branch mode. */
export const CHECKOUT_BRANCH = 'c:checkout-branch'

/** Wraps the first occurrence of query in <mark>. */
export function Highlight({ text, query }: { text: string; query: string }) {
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

/** Opens a URL here, or in a new tab. */
function useOpen() {
  const navigate = useNavigate()
  return useCallback(
    (url: string, newTab: boolean) => (newTab ? window.open(url, '_blank') : navigate(url)),
    [navigate],
  )
}

/** Local branches, then remote ones. */
export function useBranchItems(): Item[] {
  const refs = useRefs()
  const colorOf = useColorOf()
  const repo = useRepoCtx()
  const links = useRepoLinks()
  const open = useOpen()

  return useMemo(() => {
    const list: Item[] = []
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
            <span className="mono truncate text-small">
              <BranchName dir={dir} name={name} full={b.name} query={q} />
            </span>
            {b.current && (
              <span className="ref" style={{ color, boxShadow: `inset 0 0 0 1px ${tint(color, 40)}` }}>
                current{sync && ` · ${sync}`}
              </span>
            )}
          </>
        ),
        trailing: !b.current && sync ? <span className="mono text-small text-muted">{sync}</span> : undefined,
        run: ({ newTab }) => {
          const ctx = { ...repo, name: b.name, local: b }
          if (newTab || !bc.checkout.enabled(ctx)) open(links.history(b.hash), newTab)
          else bc.checkout.run(ctx)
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
              <span className="mono truncate text-small">
                <BranchName dir={dir} name={name} full={b.name} query={q} />
              </span>
            </>
          ),
          trailing: <span className="text-small text-muted">remote</span>,
          run: ({ newTab }) => {
            if (newTab) open(links.history(b.hash), true)
            else bc.checkout.run({ ...repo, name: b.name })
          },
        })
      }
    }
    return list
  }, [refs, colorOf, repo, links, open])
}

/** The commit that commit commands act on, if any: the one selected in the history. */
function useSelectedCommit(): CommitCtx | undefined {
  const status = useStatus()
  const recent = useRecentCommits()
  const repo = useRepoCtx()
  const [params] = useSearchParams()
  const selectedHash = params.get('commit') ?? status?.head ?? ''

  // Subject of the selected commit for confirmation dialogs; usually already
  // loaded for the history screen's details panel.
  const selectedCommit = useCommit(selectedHash && selectedHash !== WIP ? selectedHash : undefined)
  const selectedSubject =
    (selectedCommit.isPlaceholderData ? undefined : selectedCommit.data?.subject) ??
    recent?.find((c) => c.hash === selectedHash)?.subject ??
    shortHash(selectedHash)
  const selectedIsHead =
    (selectedCommit.isPlaceholderData ? undefined : selectedCommit.data?.head) ?? selectedHash === repo.head
  return useMemo(
    (): CommitCtx | undefined =>
      selectedHash && selectedHash !== WIP
        ? { ...repo, hash: selectedHash, subject: selectedSubject, isHead: selectedIsHead }
        : undefined,
    [repo, selectedHash, selectedSubject, selectedIsHead],
  )
}

/**
 * Commands that apply here, from the registry, and a few that only make
 * sense in the palette. setInput lets "Checkout branch…" switch modes.
 */
export function useCommandItems(setInput: (input: string) => void): Item[] {
  const { openDialog } = useRepo()
  const headColor = useHeadColor()
  const repo = useRepoCtx()
  const links = useRepoLinks()
  const navigate = useNavigate()
  const selected = useSelectedCommit()
  const remotes = useRefs()?.remotes

  return useMemo(() => {
    const list: Item[] = []
    const item = (id: string, icon: IconName, text: string, run: () => void, render?: (q: string) => ReactNode) =>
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
    const command = <C,>(cmd: Command<C>, ctx: C, render?: (q: string) => ReactNode) => {
      if (cmd.enabled(ctx)) item(cmd.id, cmd.icon, (cmd.title ?? cmd.label)(ctx), () => cmd.run(ctx), render)
    }

    command(rc.continue, repo)
    command(rc.abort, repo)
    command(rc.fetch, repo)
    command(rc.pull, repo)
    command(rc.push, repo)
    item('checkout-branch', 'branch', 'Checkout branch…', () => setInput('@'))
    command(rc.createBranch, repo)
    command(rc.compare, repo)
    item('commit', 'edit', 'Commit changes…', () => navigate(links.changes()))
    command(rc.stageAll, repo)
    command(rc.unstageAll, repo)
    command(rc.stash, repo)
    command(rc.popLatestStash, repo)
    if (selected) {
      const short = shortHash(selected.hash)
      const onto = selected.branch || 'HEAD'
      command(cc.checkout, selected)
      command(cc.cherryPick, selected, (q) => (
        <>
          <Highlight text="Cherry-pick " query={q} />
          <span className="mono text-small" style={{ color: headColor }}>
            {short}
          </span>{' '}
          <Highlight text={`onto ${onto}…`} query={q} />
        </>
      ))
      command(cc.revert, selected)
      command(cc.createBranch, selected)
      command(cc.reset, selected)
      command(cc.compare, selected)
      command(cc.copyHash, selected)
    }
    command(rc.pullRebase, repo)
    command(rc.pullFastForward, repo)
    command(rc.forcePush, repo)
    command(rc.addRemote, repo)
    for (const remote of remotes ?? []) {
      const ctx = { ...repo, remote }
      // Ids tell the items apart, so each names its remote.
      for (const cmd of [rmc.fetch, rmc.edit, rmc.copyUrl, rmc.remove]) {
        command({ ...cmd, id: `${cmd.id}:${remote.name}` }, ctx)
      }
    }
    item('history', 'branch', 'Go to history', () => navigate(links.history()))
    item('changes', 'edit', 'Go to working copy', () => navigate(links.changes()))
    item('open-repo', 'folder', 'Open repository…', () => openDialog({ type: 'open-repo' }))
    item('theme-toggle', 'theme', 'Toggle light/dark mode', toggleTheme)
    for (const theme of ['gray', 'dark', 'light'] satisfies Theme[]) {
      item(`theme-${theme}`, 'theme', `Theme: ${theme[0].toUpperCase()}${theme.slice(1)}`, () => setPrefs({ theme }))
    }
    return list
  }, [repo, selected, remotes, headColor, links, navigate, openDialog, setInput])
}

export interface CommitItems {
  items: Item[]
  /**
   * True once the server's answer for exactly this query has arrived. Until
   * then commits are matched locally, like everything else.
   */
  fromServer: boolean
  /** A server search is in flight. */
  searching: boolean
}

/**
 * Commits: server-side search once there is a query, otherwise the most
 * recent ones. query is what was typed; searchText is its debounced value,
 * which the server is asked about when search is true.
 */
export function useCommitItems(query: string, searchText: string, search: boolean): CommitItems {
  const commitColors = useCommitColors()
  const recent = useRecentCommits()
  const links = useRepoLinks()
  const open = useOpen()

  const found = usePaletteSearch(searchText, searchText.length >= 2 && search)
  const fromServer = searchText.length >= 2 && searchText === query && !!found.data && !found.isPlaceholderData

  const items = useMemo(() => {
    const commits = (fromServer && found.data ? found.data : recent) ?? []
    return commits.map((c): Item => {
      const color = commitColors.get(c.hash)
      return {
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
          <span className="mono flex-none text-small text-muted">
            {shortHash(c.hash)} · {relativeDate(c.date)}
          </span>
        ),
        run: ({ newTab }) => open(links.history(c.hash), newTab),
      }
    })
  }, [fromServer, found.data, recent, commitColors, links, open])

  return { items, fromServer, searching: found.isFetching }
}
