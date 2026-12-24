import { useMemo } from 'react'
import { useActions, type Actions } from './actions'
import type { Branch, Remote, RepoState, Stash, Tag } from './api/types'
import type { IconName } from './components/Icon'
import type { MenuEntry } from './components/Menu'
import { branchComparison, revName } from './lib/compare'
import { shortHash } from './lib/format'
import { useRefs, useStatus } from './queries'

/**
 * Every operation the interface offers on a commit, branch, tag, stash, remote
 * or the repository, defined once. Context menus, buttons and the command palette
 * pick commands from here by id, so when an operation is available and what
 * it is called are decided in one place. Running it is up to useActions().
 */
export interface Command<C> {
  id: string
  /** For a menu or button beside the target, so the target goes unnamed. */
  label: (ctx: C) => string
  /** Names the target too, for the command palette. Defaults to label. */
  title?: (ctx: C) => string
  /** A shorter label for a compact button. Defaults to label. */
  short?: string
  icon: IconName
  danger?: boolean
  enabled: (ctx: C) => boolean
  run: (ctx: C) => void
}

/** What every command may need to know about the repository. */
export interface RepoCtx {
  actions: Actions
  /** The checked-out branch; empty while HEAD is detached or unknown. */
  branch: string
  detached: boolean
  /** The trunk, such as main; empty until refs load. */
  defaultBranch: string
  /** Hash of HEAD; empty before the first commit. */
  head: string
  upstream: string
  /** The operation in progress, if any. */
  state: RepoState
  /** The newest stash, if there is one. */
  latestStash?: Stash
}

export interface CommitCtx extends RepoCtx {
  hash: string
  subject: string
  /** Whether this is the checked-out commit. */
  isHead: boolean
}

/** A local branch, or a remote-tracking one when local is undefined. */
export interface BranchCtx extends RepoCtx {
  name: string
  local?: Branch
}

export interface TagCtx extends RepoCtx {
  tag: Tag
}

export interface StashCtx extends RepoCtx {
  stash: Stash
}

export interface RemoteCtx extends RepoCtx {
  remote: Remote
}

/** What operations on the current branch are applied to. */
const onto = (c: RepoCtx) => c.branch || 'HEAD'
const always = () => true
/** The checked-out branch by its full name, or HEAD. */
const currentRev = (c: RepoCtx) => (c.branch ? `refs/heads/${c.branch}` : 'HEAD')

/** Types a group of commands while keeping their names known to the compiler. */
const define =
  <C,>() =>
  <K extends string>(commands: Record<K, Command<C>>) =>
    commands

export const repoCommands = define<RepoCtx>()({
  continue: {
    id: 'repo.continue',
    label: (c) => `Continue ${c.state}`,
    icon: 'check',
    enabled: (c) => c.state !== '',
    run: (c) => void c.actions.resolve('continue', c.state),
  },
  abort: {
    id: 'repo.abort',
    label: (c) => `Abort ${c.state}`,
    icon: 'x',
    enabled: (c) => c.state !== '',
    run: (c) => void c.actions.resolve('abort', c.state),
  },
  fetch: {
    id: 'repo.fetch',
    label: () => 'Fetch all remotes',
    icon: 'fetch',
    enabled: always,
    run: (c) => void c.actions.fetch(),
  },
  pull: {
    id: 'repo.pull',
    label: () => 'Pull',
    icon: 'pull',
    enabled: (c) => !c.detached,
    run: (c) => void c.actions.pull(),
  },
  pullRebase: {
    id: 'repo.pull-rebase',
    label: () => 'Pull with rebase',
    icon: 'pull',
    enabled: (c) => !c.detached,
    run: (c) => void c.actions.pull('rebase'),
  },
  pullFastForward: {
    id: 'repo.pull-ff',
    label: () => 'Pull, fast-forward only',
    icon: 'pull',
    enabled: (c) => !c.detached,
    run: (c) => void c.actions.pull('ff-only'),
  },
  push: {
    id: 'repo.push',
    label: (c) => (c.upstream ? 'Push' : 'Publish branch'),
    icon: 'push',
    enabled: (c) => !c.detached,
    run: (c) => void c.actions.push(),
  },
  forcePush: {
    id: 'repo.force-push',
    label: () => 'Force push (with lease)…',
    icon: 'push',
    danger: true,
    enabled: (c) => !c.detached,
    run: (c) => c.actions.forcePush(),
  },
  createBranch: {
    id: 'repo.create-branch',
    label: () => 'Create branch…',
    icon: 'plus',
    enabled: always,
    run: (c) => c.actions.createBranch(),
  },
  addRemote: {
    id: 'repo.add-remote',
    label: () => 'Add remote…',
    icon: 'cloud',
    enabled: always,
    run: (c) => c.actions.addRemote(),
  },
  compare: {
    id: 'repo.compare',
    label: () => 'Compare branches or commits',
    icon: 'compare',
    enabled: (c) => c.head !== '',
    run: (c) => c.actions.compare(),
  },
  stageAll: {
    id: 'repo.stage-all',
    label: () => 'Stage all changes',
    icon: 'plus',
    enabled: always,
    run: (c) => void c.actions.stageAll(),
  },
  unstageAll: {
    id: 'repo.unstage-all',
    label: () => 'Unstage all changes',
    icon: 'minus',
    enabled: always,
    run: (c) => void c.actions.unstageAll(),
  },
  stash: {
    id: 'repo.stash',
    label: () => 'Stash changes…',
    icon: 'stash',
    enabled: always,
    run: (c) => c.actions.stash(),
  },
  popLatestStash: {
    id: 'repo.stash-pop',
    label: () => 'Pop latest stash',
    icon: 'stash',
    enabled: (c) => c.latestStash !== undefined,
    run: (c) => {
      if (c.latestStash) void c.actions.stashPop(c.latestStash)
    },
  },
})

export const commitCommands = define<CommitCtx>()({
  checkout: {
    id: 'commit.checkout',
    label: () => 'Check out this commit',
    title: (c) => `Check out commit ${shortHash(c.hash)} (detached HEAD)`,
    icon: 'commit',
    enabled: (c) => !c.isHead,
    run: (c) => void c.actions.checkoutCommit(c.hash),
  },
  createBranch: {
    id: 'commit.create-branch',
    label: () => 'New branch here…',
    title: (c) => `Create branch at ${shortHash(c.hash)}…`,
    short: 'Branch here',
    icon: 'plus',
    enabled: always,
    run: (c) => c.actions.createBranch(c.hash, shortHash(c.hash)),
  },
  createTag: {
    id: 'commit.create-tag',
    label: () => 'New tag here…',
    title: (c) => `Create tag at ${shortHash(c.hash)}…`,
    icon: 'tag',
    enabled: always,
    run: (c) => c.actions.createTag(c.hash, shortHash(c.hash)),
  },
  cherryPick: {
    id: 'commit.cherry-pick',
    label: (c) => `Cherry-pick onto ${onto(c)}…`,
    title: (c) => `Cherry-pick ${shortHash(c.hash)} onto ${onto(c)}…`,
    short: 'Cherry-pick',
    icon: 'cherry',
    enabled: (c) => !c.isHead,
    run: (c) => c.actions.cherryPick(c.hash, c.subject),
  },
  revert: {
    id: 'commit.revert',
    label: () => 'Revert…',
    title: (c) => `Revert ${shortHash(c.hash)}…`,
    short: 'Revert',
    icon: 'undo',
    enabled: always,
    run: (c) => c.actions.revert(c.hash, c.subject),
  },
  reset: {
    id: 'commit.reset',
    label: (c) => `Reset ${onto(c)} to here…`,
    title: (c) => `Reset ${onto(c)} to ${shortHash(c.hash)}…`,
    icon: 'reset',
    // Resetting needs a branch to move, and moving it to where it is does nothing.
    enabled: (c) => !c.isHead && c.branch !== '',
    run: (c) => c.actions.reset(c.hash, c.subject),
  },
  compare: {
    id: 'commit.compare',
    label: (c) => `Compare with ${onto(c)}`,
    title: (c) => `Compare ${shortHash(c.hash)} with ${onto(c)}`,
    icon: 'compare',
    enabled: (c) => !c.isHead,
    run: (c) => c.actions.compare({ from: c.hash, to: currentRev(c), mode: 'direct' }),
  },
  copyHash: {
    id: 'commit.copy-hash',
    label: () => 'Copy commit hash',
    title: (c) => `Copy hash of ${shortHash(c.hash)}`,
    icon: 'copy',
    enabled: always,
    run: (c) => void c.actions.copy(c.hash, 'commit hash'),
  },
})

const isCurrent = (c: BranchCtx) => c.local?.current === true
const branchRef = (c: BranchCtx) => `refs/${c.local ? 'heads' : 'remotes'}/${c.name}`
const comparison = (c: BranchCtx) => branchComparison(branchRef(c), c)
/** The branch that a branch is compared with. */
const comparedWith = (c: BranchCtx) => {
  const pair = comparison(c)
  return pair ? revName(pair.from === branchRef(c) ? pair.to : pair.from) : 'another branch'
}

export const branchCommands = define<BranchCtx>()({
  checkout: {
    id: 'branch.checkout',
    label: (c) => (c.local ? 'Check out' : 'Check out as local branch'),
    title: (c) => (c.local ? `Switch to ${c.name}` : `Check out ${c.name} as a local branch`),
    icon: 'check',
    enabled: (c) => !isCurrent(c),
    run: (c) => void (c.local ? c.actions.checkoutBranch(c.name) : c.actions.checkoutRemote(c.name)),
  },
  merge: {
    id: 'branch.merge',
    label: (c) => `Merge into ${onto(c)}`,
    title: (c) => `Merge ${c.name} into ${onto(c)}`,
    icon: 'merge',
    enabled: (c) => !isCurrent(c),
    run: (c) => void c.actions.merge(c.name),
  },
  rebase: {
    id: 'branch.rebase',
    label: (c) => `Rebase ${onto(c)} onto this`,
    title: (c) => `Rebase ${onto(c)} onto ${c.name}`,
    icon: 'branch',
    enabled: (c) => !isCurrent(c) && c.branch !== '',
    run: (c) => void c.actions.rebase(c.name),
  },
  compare: {
    id: 'branch.compare',
    label: (c) => `Compare with ${comparedWith(c)}`,
    title: (c) => `Compare ${c.name} with ${comparedWith(c)}`,
    icon: 'compare',
    enabled: (c) => comparison(c) !== undefined,
    run: (c) => c.actions.compare(comparison(c)),
  },
  createBranch: {
    id: 'branch.create-branch',
    label: () => 'New branch from here…',
    title: (c) => `Create branch from ${c.name}…`,
    icon: 'plus',
    enabled: always,
    run: (c) => c.actions.createBranch(c.name, c.name),
  },
  copyName: {
    id: 'branch.copy-name',
    label: () => 'Copy branch name',
    icon: 'copy',
    enabled: always,
    run: (c) => void c.actions.copy(c.name, 'branch name'),
  },
  delete: {
    id: 'branch.delete',
    label: () => 'Delete branch…',
    title: (c) => `Delete branch ${c.name}…`,
    icon: 'trash',
    danger: true,
    enabled: (c) => c.local !== undefined && !c.local.current,
    run: (c) => {
      if (c.local) c.actions.deleteBranch(c.local)
    },
  },
})

export const tagCommands = define<TagCtx>()({
  checkout: {
    id: 'tag.checkout',
    label: () => 'Check out (detached HEAD)',
    title: (c) => `Check out tag ${c.tag.name} (detached HEAD)`,
    icon: 'commit',
    enabled: always,
    run: (c) => void c.actions.checkoutCommit(c.tag.name, c.tag.name),
  },
  createBranch: {
    id: 'tag.create-branch',
    label: () => 'New branch from here…',
    title: (c) => `Create branch from tag ${c.tag.name}…`,
    icon: 'plus',
    enabled: always,
    run: (c) => c.actions.createBranch(c.tag.name, c.tag.name),
  },
  compare: {
    id: 'tag.compare',
    label: (c) => `Compare with ${onto(c)}`,
    title: (c) => `Compare tag ${c.tag.name} with ${onto(c)}`,
    icon: 'compare',
    enabled: always,
    run: (c) => c.actions.compare({ from: `refs/tags/${c.tag.name}`, to: currentRev(c) }),
  },
  copyName: {
    id: 'tag.copy-name',
    label: () => 'Copy tag name',
    icon: 'copy',
    enabled: always,
    run: (c) => void c.actions.copy(c.tag.name, 'tag name'),
  },
  delete: {
    id: 'tag.delete',
    label: () => 'Delete tag…',
    title: (c) => `Delete tag ${c.tag.name}…`,
    icon: 'trash',
    danger: true,
    enabled: always,
    run: (c) => c.actions.deleteTag(c.tag.name),
  },
})

export const stashCommands = define<StashCtx>()({
  apply: {
    id: 'stash.apply',
    label: () => 'Apply',
    title: (c) => `Apply stash “${c.stash.message}”`,
    icon: 'check',
    enabled: always,
    run: (c) => void c.actions.stashApply(c.stash),
  },
  pop: {
    id: 'stash.pop',
    label: () => 'Pop (apply and drop)',
    title: (c) => `Pop stash “${c.stash.message}”`,
    icon: 'pull',
    enabled: always,
    run: (c) => void c.actions.stashPop(c.stash),
  },
  drop: {
    id: 'stash.drop',
    label: () => 'Drop…',
    title: (c) => `Drop stash “${c.stash.message}”…`,
    icon: 'trash',
    danger: true,
    enabled: always,
    run: (c) => c.actions.stashDrop(c.stash),
  },
})

/** False for a remote that only has tracking branches left; see Remote.url. */
const isConfigured = (c: RemoteCtx) => c.remote.url !== ''

export const remoteCommands = define<RemoteCtx>()({
  fetch: {
    id: 'remote.fetch',
    label: () => 'Fetch',
    title: (c) => `Fetch ${c.remote.name}`,
    icon: 'fetch',
    enabled: isConfigured,
    run: (c) => void c.actions.fetchRemote(c.remote.name),
  },
  edit: {
    id: 'remote.edit',
    label: () => 'Edit remote…',
    title: (c) => `Edit remote ${c.remote.name}…`,
    icon: 'edit',
    enabled: isConfigured,
    run: (c) => c.actions.editRemote(c.remote),
  },
  copyUrl: {
    id: 'remote.copy-url',
    label: () => 'Copy URL',
    title: (c) => `Copy URL of ${c.remote.name}`,
    icon: 'copy',
    enabled: (c) => c.remote.configUrl !== '',
    run: (c) => void c.actions.copy(c.remote.configUrl, 'remote URL'),
  },
  remove: {
    id: 'remote.remove',
    label: () => 'Remove remote…',
    title: (c) => `Remove remote ${c.remote.name}…`,
    icon: 'trash',
    danger: true,
    enabled: isConfigured,
    run: (c) => c.actions.removeRemote(c.remote),
  },
})

/** The repository context every command builds on. */
export function useRepoCtx(): RepoCtx {
  const actions = useActions()
  const status = useStatus()
  const refs = useRefs()
  const latestStash = refs?.stashes[0]
  const defaultBranch = refs?.defaultBranch ?? ''
  return useMemo(
    () => ({
      actions,
      branch: status?.branch ?? '',
      detached: status?.detached ?? false,
      defaultBranch,
      head: status?.head ?? '',
      upstream: status?.upstream ?? '',
      state: status?.state ?? '',
      latestStash,
    }),
    [actions, status?.branch, status?.detached, status?.head, status?.upstream, status?.state, defaultBranch, latestStash],
  )
}

/** Runs a command if it applies; for shortcuts such as a double-click. */
export function runIfEnabled<C>(cmd: Command<C>, ctx: C) {
  if (cmd.enabled(ctx)) cmd.run(ctx)
}

/** A command as a menu entry, greyed out where it does not apply. */
export function menuEntry<C>(cmd: Command<C>, ctx: C): MenuEntry {
  return {
    label: cmd.label(ctx),
    icon: cmd.icon,
    danger: cmd.danger,
    disabled: !cmd.enabled(ctx),
    onSelect: () => cmd.run(ctx),
  }
}

/** Menu entries for commands, with 'separator' passed through. */
export function menuEntries<C>(ctx: C, items: (Command<C> | 'separator')[]): MenuEntry[] {
  return items.map((it) => (it === 'separator' ? it : menuEntry(it, ctx)))
}
