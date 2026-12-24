import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useActions } from '../actions'
import type { Branch, Remote, RemoteBranch, Stash, Submodule, Tag } from '../api/types'
import {
  branchCommands as bc,
  menuEntries,
  remoteCommands as rmc,
  repoCommands as rc,
  runIfEnabled,
  stashCommands as sc,
  tagCommands as tc,
  useRepoCtx,
} from '../commands'
import { entryBranches, groupBranches } from '../lib/branchgroups'
import { sortBranches, tint } from '../lib/colors'
import { plural, shortAge, shortDate, shortHash } from '../lib/format'
import { submoduleNotes, type SubmoduleNote } from '../lib/submodule'
import { useColorOf } from '../lanes'
import { useRefs, useStatus, useSubmodules } from '../queries'
import { useRepoLinks } from '../repo'
import { FilePath } from './FileRow'
import type { GraphViewState } from './history/useGraphView'
import { Icon } from './Icon'
import { WithContextMenu, type MenuEntry } from './Menu'

const TAGS_SHOWN = 8
const BRANCHES_SHOWN = 30

function branchMeta(b: Branch): { text: string; strong: boolean } {
  if (b.ahead > 0 || b.behind > 0) {
    const parts = [b.ahead > 0 && `↑${b.ahead}`, b.behind > 0 && `↓${b.behind}`].filter(Boolean)
    return { text: parts.join(' '), strong: true }
  }
  if (b.gone) return { text: 'gone', strong: false }
  if (b.merged) return { text: 'merged', strong: false }
  if (b.upstream) return { text: 'synced', strong: false }
  return { text: 'local', strong: false }
}

/** A submodule's notes, one to a line, with commits in monospace. */
function Notes({ notes }: { notes: SubmoduleNote[] }) {
  return notes.map((n, i) => (
    <span key={i} className="text-small text-muted">
      {typeof n === 'string' ? (
        n
      ) : (
        <>
          at <span className="mono text-label">{shortHash(n.head)}</span>, recorded{' '}
          <span className="mono text-label">{shortHash(n.recorded)}</span>
        </>
      )}
    </span>
  ))
}

/** The eye beside a ref, which puts it into the history graph or takes it out. */
function GraphEye({ view, refName, name }: { view: GraphViewState; refName: string; name: string }) {
  const followed = view.followed.has(refName)
  const enabled = view.canToggle(refName)
  const only = view.scope !== 'current'
  const title = enabled
    ? `${followed ? 'Hide from' : 'Show in'} the graph${only ? '\nAlt-click to show only this' : ''}`
    : view.scope === 'current'
      ? 'Always in the graph while it shows the current branch'
      : 'The graph has to follow something'
  return (
    <button
      className="ib eye"
      aria-label={`${name} in the graph`}
      aria-pressed={followed}
      aria-disabled={!enabled || undefined}
      title={title}
      onClick={(e) => {
        if (e.altKey && only) view.only(refName)
        else if (enabled) view.toggle(refName)
      }}
    >
      <Icon name={followed ? 'eye' : 'eye-off'} size={14} />
    </button>
  )
}

export function Sidebar({ selected, view }: { selected?: string; view: GraphViewState }) {
  const status = useStatus()
  const refs = useRefs()
  const submodules = useSubmodules()
  const actions = useActions()
  const colorOf = useColorOf()
  const links = useRepoLinks()
  const repo = useRepoCtx()
  const navigate = useNavigate()
  const [openRemotes, setOpenRemotes] = useState<Record<string, boolean>>({})
  const [allTags, setAllTags] = useState(false)
  const [allBranches, setAllBranches] = useState(false)
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({})
  // The group holding the checked-out branch when it was last opened for it.
  const [openedFor, setOpenedFor] = useState<string>()

  const changes = status?.files.length ?? 0
  const show = (hash: string) => navigate(links.history(hash))

  // What the eye does, and showing only this ref.
  const graphEntries = (ref: string): MenuEntry[] => {
    const followed = view.followed.has(ref)
    return [
      {
        label: followed ? 'Hide from graph' : 'Show in graph',
        icon: followed ? 'eye-off' : 'eye',
        disabled: !view.canToggle(ref),
        onSelect: () => view.toggle(ref),
      },
      view.scope !== 'current' && { label: 'Show only this in graph', icon: 'eye', onSelect: () => view.only(ref) },
      'separator',
    ]
  }

  const branchMenu = (b: Branch) => (): MenuEntry[] => {
    const ctx = { ...repo, name: b.name, local: b }
    return [
      ...menuEntries(ctx, [bc.checkout, bc.compare, 'separator', bc.merge, bc.rebase, bc.createBranch, 'separator']),
      ...graphEntries(`refs/heads/${b.name}`),
      ...menuEntries(ctx, [bc.copyName, bc.delete]),
    ]
  }

  const remoteMenu = (remote: Remote) => (): MenuEntry[] =>
    menuEntries({ ...repo, remote }, [rmc.fetch, rmc.edit, rmc.copyUrl, 'separator', rmc.remove])

  const remoteBranchMenu = (b: RemoteBranch) => (): MenuEntry[] => {
    const ctx = { ...repo, name: b.name }
    return [
      ...menuEntries(ctx, [bc.checkout, bc.compare, bc.merge, bc.rebase, 'separator']),
      ...graphEntries(`refs/remotes/${b.name}`),
      ...menuEntries(ctx, [bc.copyName]),
    ]
  }

  const tagMenu = (t: Tag) => (): MenuEntry[] => {
    const ctx = { ...repo, tag: t }
    return [
      ...menuEntries(ctx, [tc.checkout, tc.compare, tc.createBranch, 'separator']),
      ...graphEntries(`refs/tags/${t.name}`),
      ...menuEntries(ctx, [tc.copyName, tc.delete]),
    ]
  }

  const stashMenu = (s: Stash) => (): MenuEntry[] => {
    const ctx = { ...repo, stash: s }
    return [
      ...menuEntries(ctx, [sc.apply, sc.pop]),
      { label: 'View changes', icon: 'file', onSelect: () => navigate(links.diff(s.hash)) },
      'separator',
      ...menuEntries(ctx, [sc.drop]),
    ]
  }

  // The Changes screen at a submodule's path, when it has a row there:
  // its unstaged change if it has one, else its staged one.
  const changesAt = (path: string) => {
    const f = status?.files.find((f) => f.path === path)
    return f ? links.changes(path, !f.unstaged) : undefined
  }

  const submoduleMenu = (s: Submodule) => (): MenuEntry[] => {
    const changes = changesAt(s.path)
    return [
      changes ? { label: 'Show changes', icon: 'file', onSelect: () => navigate(changes) } : null,
      { label: 'Copy path', icon: 'copy', onSelect: () => actions.copy(s.path, 'path') },
    ]
  }

  // In display order, branches that share a prefix grouped, with the checked-out
  // branch's entry always within the first few so a long list can be cut short
  // without hiding it.
  const branches = refs ? sortBranches(refs.branches, refs.defaultBranch) : []
  const entries = refs ? groupBranches(branches, refs.defaultBranch) : []
  const currentAt = entries.findIndex((e) => entryBranches(e).some((b) => b.current))
  if (currentAt >= BRANCHES_SHOWN) entries.splice(1, 0, ...entries.splice(currentAt, 1))
  const shownEntries = allBranches ? entries : entries.slice(0, BRANCHES_SHOWN)

  // A group opens when the branch checked out comes to be in it, and otherwise
  // stays as it was last left: closed, at first.
  const currentEntry = entries[currentAt]
  const currentGroup = currentEntry && 'prefix' in currentEntry ? currentEntry.prefix : undefined
  if (currentGroup !== openedFor) {
    setOpenedFor(currentGroup)
    if (currentGroup) setOpenGroups((o) => ({ ...o, [currentGroup]: true }))
  }

  // A branch's row; in a group, indented and named without the group's prefix.
  const branchRow = (b: Branch, group?: string) => {
    const color = colorOf(b.name)
    const meta = branchMeta(b)
    const active = selected === b.hash
    const ref = `refs/heads/${b.name}`
    const out = !view.followed.has(ref)
    return (
      <WithContextMenu key={b.name} entries={branchMenu(b)}>
        <div className="sbrow" data-out={out || undefined}>
          <button
            className={group ? 'sb pl-9' : 'sb'}
            style={{
              background: out ? undefined : tint(color, b.current ? 12 : 7),
              boxShadow: active ? `inset 0 0 0 1px ${tint(color, 45)}` : undefined,
            }}
            title={`${b.name}\nDouble-click to check out`}
            onClick={() => show(b.hash)}
            onDoubleClick={() => runIfEnabled(bc.checkout, { ...repo, name: b.name, local: b })}
          >
            <span
              className="dot"
              style={{ background: color, boxShadow: b.current ? `0 0 0 3px ${tint(color, 25)}` : undefined }}
            />
            <span className={`grow mono text-small${b.current ? ' font-medium' : ''}`}>
              {group ? b.name.slice(group.length + 1) : b.name}
            </span>
            <span className="meta" style={meta.strong && !out ? { color, fontWeight: 600 } : undefined}>
              {meta.text}
            </span>
          </button>
          <GraphEye view={view} refName={ref} name={b.name} />
        </div>
      </WithContextMenu>
    )
  }

  const groupRows = (prefix: string, members: Branch[]) => {
    const open = openGroups[prefix] ?? false
    // Muted, as a branch is, when none of the group's branches is in the graph.
    const out = members.every((b) => !view.followed.has(`refs/heads/${b.name}`))
    return (
      <div key={`${prefix}/`}>
        <button
          className={out ? 'sb text-muted' : 'sb'}
          aria-expanded={open}
          onClick={() => setOpenGroups((o) => ({ ...o, [prefix]: !open }))}
        >
          <Icon name={open ? 'chevron-down' : 'chevron-right'} className="text-muted" />
          <span className="grow mono text-small">{prefix}/</span>
          <span className="meta">{plural(members.length, 'branch', 'branches')}</span>
        </button>
        {open && members.map((b) => branchRow(b, prefix))}
      </div>
    )
  }

  const tags = refs?.tags ?? []
  const shownTags = allTags ? tags : tags.slice(0, TAGS_SHOWN)

  return (
    <nav
      aria-label="Repository"
      className="hidden w-[248px] flex-none flex-col gap-5 overflow-y-auto border-r border-line bg-panel px-2 py-3.5 lg:flex"
    >
      <div>
        <p className="side-h">Workspace</p>
        <Link className="sb" to={links.changes()}>
          <Icon name="edit" className="text-muted" />
          Working copy
          {changes > 0 && <span className="cnt ml-auto">{changes}</span>}
        </Link>
        <Link className="sb bg-hover font-semibold" to={links.history()} aria-current="page">
          <Icon name="branch" className="text-muted" />
          History
        </Link>
      </div>

      <div>
        <p className="side-h">Local branches</p>
        {shownEntries.map((e) => ('branch' in e ? branchRow(e.branch) : groupRows(e.prefix, e.branches)))}
        {entries.length > BRANCHES_SHOWN && (
          <button className="sb text-muted" onClick={() => setAllBranches(!allBranches)}>
            <Icon name={allBranches ? 'chevron-down' : 'chevron-right'} />
            {allBranches ? 'Show fewer' : `Show all ${branches.length} branches`}
          </button>
        )}
        {refs && branches.length === 0 && <p className="m-0 px-2.5 py-1 text-small text-muted">No branches yet</p>}
      </div>

      {refs && (
        <div>
          <div className="flex items-center justify-between">
            <p className="side-h">Remotes</p>
            <button className="ib" aria-label="Add remote" title="Add remote" onClick={() => rc.addRemote.run(repo)}>
              <Icon name="plus" size={14} />
            </button>
          </div>
          {refs.remotes.length === 0 && <p className="m-0 px-2.5 py-1 text-small text-muted">No remotes yet</p>}
          {refs.remotes.map((remote) => {
            const open = openRemotes[remote.name] ?? false
            return (
              <div key={remote.name}>
                <WithContextMenu entries={remoteMenu(remote)}>
                  <button
                    className="sb"
                    aria-expanded={open}
                    title={remote.url ? `${remote.url}\nRight-click to fetch, edit or remove` : 'No longer configured'}
                    onClick={() => setOpenRemotes((o) => ({ ...o, [remote.name]: !open }))}
                  >
                    <Icon name={open ? 'chevron-down' : 'chevron-right'} className="text-muted" />
                    <span className="grow">{remote.name}</span>
                    <span className="meta">{plural(remote.branches.length, 'branch', 'branches')}</span>
                  </button>
                </WithContextMenu>
                {open &&
                  remote.branches.map((b) => {
                    const ref = `refs/remotes/${b.name}`
                    return (
                      <WithContextMenu key={b.name} entries={remoteBranchMenu(b)}>
                        <div className="sbrow" data-out={!view.followed.has(ref) || undefined}>
                          <button
                            className="sb pl-9"
                            title={`${b.name}\nDouble-click to check out`}
                            onClick={() => show(b.hash)}
                            onDoubleClick={() => runIfEnabled(bc.checkout, { ...repo, name: b.name })}
                          >
                            <span className="dot" style={{ background: colorOf(b.name), width: 7, height: 7 }} />
                            <span className="grow mono text-small">{b.branch}</span>
                          </button>
                          <GraphEye view={view} refName={ref} name={b.name} />
                        </div>
                      </WithContextMenu>
                    )
                  })}
              </div>
            )
          })}
        </div>
      )}

      {tags.length > 0 && (
        <div>
          <p className="side-h">Tags</p>
          {shownTags.map((t) => {
            const ref = `refs/tags/${t.name}`
            return (
              <WithContextMenu key={t.name} entries={tagMenu(t)}>
                <div className="sbrow" data-out={!view.followed.has(ref) || undefined}>
                  <button className="sb" title={t.name} onClick={() => show(t.hash)}>
                    <Icon name="tag" className="text-muted" />
                    <span className="grow mono text-small">{t.name}</span>
                    <span className="meta">{shortDate(t.date)}</span>
                  </button>
                  <GraphEye view={view} refName={ref} name={t.name} />
                </div>
              </WithContextMenu>
            )
          })}
          {tags.length > TAGS_SHOWN && (
            <button className="sb text-muted" onClick={() => setAllTags(!allTags)}>
              <Icon name={allTags ? 'chevron-down' : 'chevron-right'} />
              {allTags ? 'Show fewer' : `Show all ${tags.length} tags`}
            </button>
          )}
        </div>
      )}

      {refs && refs.stashes.length > 0 && (
        <div>
          <p className="side-h">Stashes</p>
          {refs.stashes.map((s) => (
            <WithContextMenu key={s.hash} entries={stashMenu(s)}>
              <button
                className="sb"
                title={`${s.message}\nRight-click to apply, pop or drop`}
                onClick={() => navigate(links.diff(s.hash))}
              >
                <Icon name="stash" className="text-muted" />
                <span className="grow">{s.message}</span>
                <span className="meta">{shortAge(s.date)}</span>
              </button>
            </WithContextMenu>
          ))}
        </div>
      )}

      {submodules && submodules.length > 0 && (
        <div>
          <p className="side-h">Submodules</p>
          {submodules.map((s) => {
            const notes = submoduleNotes(s)
            const changes = changesAt(s.path)
            const title = [
              s.path,
              s.registered ? s.url : 'Not in .gitmodules: its commit is recorded, but nobody else can fetch it',
              changes ? 'Click to show its changes, right-click for more' : 'Right-click to copy its path',
            ]
            return (
              <WithContextMenu key={s.path} entries={submoduleMenu(s)}>
                <button
                  className={notes.length > 0 ? 'sb h-auto min-h-8 py-1.5' : 'sb'}
                  title={title.filter(Boolean).join('\n')}
                  onClick={changes ? () => navigate(changes) : undefined}
                >
                  <Icon name="folder" className="text-muted" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <FilePath path={s.path} />
                    <Notes notes={notes} />
                  </span>
                </button>
              </WithContextMenu>
            )
          })}
        </div>
      )}
    </nav>
  )
}
