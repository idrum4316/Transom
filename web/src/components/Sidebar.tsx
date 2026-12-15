import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useActions } from '../actions'
import type { Branch, RemoteBranch, Stash, Tag } from '../api/types'
import { sortBranches, tint } from '../lib/colors'
import { plural, shortAge, shortDate } from '../lib/format'
import { useColorOf } from '../lanes'
import { useRefs, useStatus } from '../queries'
import { useRepoLinks } from '../repo'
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

export function Sidebar({ selected }: { selected?: string }) {
  const status = useStatus()
  const refs = useRefs()
  const colorOf = useColorOf()
  const links = useRepoLinks()
  const actions = useActions()
  const navigate = useNavigate()
  const [openRemotes, setOpenRemotes] = useState<Record<string, boolean>>({})
  const [allTags, setAllTags] = useState(false)
  const [allBranches, setAllBranches] = useState(false)

  const changes = status?.files.length ?? 0
  const current = status?.branch ?? ''
  const show = (hash: string) => navigate(links.history(hash))

  const branchMenu = (b: Branch) => (): MenuEntry[] => [
    {
      label: 'Check out',
      icon: 'check',
      disabled: b.current,
      onSelect: () => actions.checkoutBranch(b.name),
    },
    'separator',
    {
      label: `Merge into ${current || 'HEAD'}`,
      icon: 'merge',
      disabled: b.current,
      onSelect: () => actions.merge(b.name),
    },
    {
      label: `Rebase ${current || 'HEAD'} onto this`,
      icon: 'branch',
      disabled: b.current || !current,
      onSelect: () => actions.rebase(b.name),
    },
    { label: 'New branch from here…', icon: 'plus', onSelect: () => actions.createBranch(b.name, b.name) },
    'separator',
    { label: 'Copy branch name', icon: 'copy', onSelect: () => actions.copy(b.name, 'branch name') },
    {
      label: 'Delete branch…',
      icon: 'trash',
      danger: true,
      disabled: b.current,
      onSelect: () => actions.deleteBranch(b),
    },
  ]

  const remoteMenu = (b: RemoteBranch) => (): MenuEntry[] => [
    { label: 'Check out as local branch', icon: 'check', onSelect: () => actions.checkoutRemote(b.name) },
    { label: `Merge into ${current || 'HEAD'}`, icon: 'merge', onSelect: () => actions.merge(b.name) },
    {
      label: `Rebase ${current || 'HEAD'} onto this`,
      icon: 'branch',
      disabled: !current,
      onSelect: () => actions.rebase(b.name),
    },
    'separator',
    { label: 'Copy branch name', icon: 'copy', onSelect: () => actions.copy(b.name, 'branch name') },
  ]

  const tagMenu = (t: Tag) => (): MenuEntry[] => [
    { label: 'Check out (detached HEAD)', icon: 'commit', onSelect: () => actions.checkoutCommit(t.name, t.name) },
    { label: 'New branch from here…', icon: 'plus', onSelect: () => actions.createBranch(t.name, t.name) },
    'separator',
    { label: 'Copy tag name', icon: 'copy', onSelect: () => actions.copy(t.name, 'tag name') },
    { label: 'Delete tag…', icon: 'trash', danger: true, onSelect: () => actions.deleteTag(t.name) },
  ]

  const stashMenu = (s: Stash) => (): MenuEntry[] => [
    { label: 'Apply', icon: 'check', onSelect: () => actions.stashApply(s) },
    { label: 'Pop (apply and drop)', icon: 'pull', onSelect: () => actions.stashPop(s) },
    { label: 'View changes', icon: 'file', onSelect: () => navigate(links.diff(s.hash)) },
    'separator',
    { label: 'Drop…', icon: 'trash', danger: true, onSelect: () => actions.stashDrop(s) },
  ]

  // In display order, with the checked-out branch always within the first few
  // so a long list can be cut short without hiding it.
  const branches = refs ? sortBranches(refs.branches, refs.defaultBranch) : []
  const currentAt = branches.findIndex((b) => b.current)
  if (currentAt >= BRANCHES_SHOWN) branches.splice(1, 0, ...branches.splice(currentAt, 1))
  const shownBranches = allBranches ? branches : branches.slice(0, BRANCHES_SHOWN)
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
        {shownBranches.map((b) => {
          const color = colorOf(b.name)
          const meta = branchMeta(b)
          const active = selected === b.hash
          return (
            <WithContextMenu key={b.name} entries={branchMenu(b)}>
              <button
                className="sb"
                style={{
                  background: tint(color, b.current ? 12 : 7),
                  boxShadow: active ? `inset 0 0 0 1px ${tint(color, 45)}` : undefined,
                }}
                title={`${b.name}\nDouble-click to check out`}
                onClick={() => show(b.hash)}
                onDoubleClick={() => !b.current && actions.checkoutBranch(b.name)}
              >
                <span
                  className="dot"
                  style={{ background: color, boxShadow: b.current ? `0 0 0 3px ${tint(color, 25)}` : undefined }}
                />
                <span className={`grow mono text-[12.5px]${b.current ? ' font-medium' : ''}`}>{b.name}</span>
                <span className="meta" style={meta.strong ? { color, fontWeight: 600 } : undefined}>
                  {meta.text}
                </span>
              </button>
            </WithContextMenu>
          )
        })}
        {branches.length > BRANCHES_SHOWN && (
          <button className="sb text-muted" onClick={() => setAllBranches(!allBranches)}>
            <Icon name={allBranches ? 'chevron-down' : 'chevron-right'} />
            {allBranches ? 'Show fewer' : `Show all ${branches.length} branches`}
          </button>
        )}
        {refs && branches.length === 0 && <p className="m-0 px-2.5 py-1 text-xs text-muted">No branches yet</p>}
      </div>

      {refs && refs.remotes.length > 0 && (
        <div>
          <p className="side-h">Remotes</p>
          {refs.remotes.map((remote) => {
            const open = openRemotes[remote.name] ?? false
            return (
              <div key={remote.name}>
                <button
                  className="sb"
                  aria-expanded={open}
                  title={remote.url}
                  onClick={() => setOpenRemotes((o) => ({ ...o, [remote.name]: !open }))}
                >
                  <Icon name={open ? 'chevron-down' : 'chevron-right'} className="text-muted" />
                  <span className="grow">{remote.name}</span>
                  <span className="meta">{plural(remote.branches.length, 'branch', 'branches')}</span>
                </button>
                {open &&
                  remote.branches.map((b) => (
                    <WithContextMenu key={b.name} entries={remoteMenu(b)}>
                      <button
                        className="sb pl-9"
                        title={`${b.name}\nDouble-click to check out`}
                        onClick={() => show(b.hash)}
                        onDoubleClick={() => actions.checkoutRemote(b.name)}
                      >
                        <span className="dot" style={{ background: colorOf(b.name), width: 7, height: 7 }} />
                        <span className="grow mono text-[12.5px]">{b.branch}</span>
                      </button>
                    </WithContextMenu>
                  ))}
              </div>
            )
          })}
        </div>
      )}

      {tags.length > 0 && (
        <div>
          <p className="side-h">Tags</p>
          {shownTags.map((t) => (
            <WithContextMenu key={t.name} entries={tagMenu(t)}>
              <button className="sb" title={t.name} onClick={() => show(t.hash)}>
                <Icon name="tag" className="text-muted" />
                <span className="grow mono text-[12.5px]">{t.name}</span>
                <span className="meta">{shortDate(t.date)}</span>
              </button>
            </WithContextMenu>
          ))}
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
    </nav>
  )
}
