/**
 * Which refs the history graph follows, worked out here as the server works
 * out where its log starts (logRevs in internal/git/log.go), so the sidebar
 * can show at once what is in the graph and what a click would change.
 */
import type { Commit, GraphScope, Ref, Refs } from '../api/types'

/** The part of a view that picks refs within its scope. */
export interface RefChoice {
  /** Refs left out, by full name. A local branch takes the branch it tracks with it. */
  hide: readonly string[]
  /** Refs added, by full name. */
  show: readonly string[]
}

const nothingChosen: RefChoice = { hide: [], show: [] }

/** A ref the graph can follow, named as the sidebar names it. */
export interface GraphRef {
  /** Full name, such as refs/remotes/origin/fix. */
  ref: string
  /** Short name, such as origin/fix. */
  name: string
  kind: 'branch' | 'remote' | 'tag'
  /** The commit it points at. */
  hash: string
}

/** Every branch, remote branch and tag, by full name. */
export function graphRefs(refs: Refs): Map<string, GraphRef> {
  const all = new Map<string, GraphRef>()
  const add = (r: GraphRef) => all.set(r.ref, r)
  for (const b of refs.branches) add({ ref: `refs/heads/${b.name}`, name: b.name, kind: 'branch', hash: b.hash })
  for (const rm of refs.remotes) {
    for (const b of rm.branches) add({ ref: `refs/remotes/${b.name}`, name: b.name, kind: 'remote', hash: b.hash })
  }
  for (const t of refs.tags) add({ ref: `refs/tags/${t.name}`, name: t.name, kind: 'tag', hash: t.hash })
  return all
}

/** The full name of a commit's label. */
export function labelRef(r: Ref): string {
  return r.type === 'head' ? `refs/heads/${r.name}` : r.type === 'remote' ? `refs/remotes/${r.name}` : `refs/tags/${r.name}`
}

/** The full name of the branch a local branch tracks, when that exists. */
function upstreamRef(upstream: string | undefined, known: ReadonlyMap<string, GraphRef>): string | undefined {
  if (!upstream) return undefined
  return [`refs/remotes/${upstream}`, `refs/heads/${upstream}`].find((r) => known.has(r))
}

/** Whether HEAD is on no branch, which the graph then follows in every scope. */
const headDetached = (refs: Refs) => refs.head !== '' && !refs.branches.some((b) => b.current)

/** The refs a scope and choice follow, by full name. */
export function followedRefs(scope: GraphScope, choice: RefChoice, refs: Refs): Set<string> {
  const known = graphRefs(refs)
  const hidden = new Set(choice.hide)
  const followed = new Set<string>()
  const add = (ref: string | undefined) => {
    if (ref && known.has(ref)) followed.add(ref)
  }
  if (scope === 'current') {
    // What is hidden does not count here.
    const b = refs.branches.find((b) => b.current)
    if (b) {
      add(`refs/heads/${b.name}`)
      add(upstreamRef(b.upstream, known))
    }
  } else {
    const tracked = new Set<string>()
    for (const b of refs.branches) {
      const up = upstreamRef(b.upstream, known)
      if (hidden.has(`refs/heads/${b.name}`)) {
        if (up) tracked.add(up)
        continue
      }
      add(`refs/heads/${b.name}`)
      if (up && !hidden.has(up)) add(up)
    }
    if (scope === 'all') {
      // A remote branch a followed branch tracks is in already.
      for (const ref of known.keys()) {
        if (!ref.startsWith('refs/heads/') && !tracked.has(ref) && !hidden.has(ref)) add(ref)
      }
    }
  }
  for (const ref of choice.show) add(ref)
  return followed
}

/**
 * The choice with a ref put into the graph or taken out of it, or undefined
 * when that cannot be done: the current scope always follows the current
 * branch, and the graph has to follow something.
 */
export function toggleRef(scope: GraphScope, choice: RefChoice, refs: Refs, ref: string): RefChoice | undefined {
  const want = !followedRefs(scope, choice, refs).has(ref)
  const hide = choice.hide.filter((r) => r !== ref)
  const show = choice.show.filter((r) => r !== ref)
  // Undoing the opposite choice comes first, so that putting a ref back in
  // undoes taking it out rather than naming it in both lists. Where hiding
  // it changes nothing, under the current scope or outside the scope, it
  // stays hidden for the scopes where it does.
  let next: RefChoice
  if (want) {
    const unhidden = { hide, show: choice.show }
    next = followedRefs(scope, unhidden, refs).has(ref) ? unhidden : { hide: choice.hide, show: [...show, ref] }
  } else {
    const unshown = { hide: choice.hide, show }
    next = followedRefs(scope, unshown, refs).has(ref) ? { hide: [...hide, ref], show } : unshown
  }
  const followed = followedRefs(scope, next, refs)
  if (followed.has(ref) !== want) return undefined
  if (followed.size === 0 && !headDetached(refs)) return undefined
  return next
}

/** Whether toggleRef can put a ref in or take it out, given the refs followed now. */
export function canToggle(
  scope: GraphScope,
  choice: RefChoice,
  refs: Refs,
  followed: ReadonlySet<string>,
  ref: string,
): boolean {
  // A ref can always be put in, and outside the current scope taken out
  // unless it and what it tracks are all that is left: only short of that
  // is the whole answer worth working out.
  if (!followed.has(ref) || (scope !== 'current' && followed.size > 2)) return true
  return toggleRef(scope, choice, refs, ref) !== undefined
}

/**
 * The choice that follows one ref, and the remote branch it tracks if it
 * is a local branch, and hides the rest of the scope. Undefined under the
 * current scope, which follows the current branch whatever is hidden.
 */
export function onlyRef(scope: GraphScope, refs: Refs, ref: string): RefChoice | undefined {
  if (scope === 'current') return undefined
  const known = graphRefs(refs)
  const branch = refs.branches.find((b) => `refs/heads/${b.name}` === ref)
  const up = upstreamRef(branch?.upstream, known)
  const keep = new Set([ref, ...(up?.startsWith('refs/remotes/') ? [up] : [])])
  // Hiding a local branch hides what it tracks, so local branches go first
  // and only what they leave behind is named on its own.
  const branches = refs.branches.map((b) => `refs/heads/${b.name}`).filter((r) => !keep.has(r))
  const rest = [...followedRefs(scope, { hide: branches, show: [] }, refs)].filter((r) => !keep.has(r))
  const next = { hide: [...branches, ...rest], show: [] }
  return followedRefs(scope, next, refs).has(ref) ? next : { ...next, show: [ref] }
}

/** What a choice changes about the refs a scope follows, by full name. */
export interface ChangedRefs {
  /** Refs the scope follows that the choice takes out. */
  hidden: ReadonlySet<string>
  /** Refs the choice adds to the scope. */
  added: ReadonlySet<string>
}

/** The refs the scope follows that the choice hides, and those it adds. */
export function changedRefs(scope: GraphScope, choice: RefChoice, refs: Refs): ChangedRefs {
  const scoped = followedRefs(scope, nothingChosen, refs)
  const followed = followedRefs(scope, choice, refs)
  return {
    hidden: new Set([...scoped].filter((r) => !followed.has(r))),
    added: new Set([...followed].filter((r) => !scoped.has(r))),
  }
}

/**
 * Commits without the labels of hidden refs, as changedRefs gives them.
 * Their commits stay where a followed ref reaches them, and without this so
 * would their labels, so that hiding a merged branch would change nothing.
 * Refs the scope leaves out keep theirs: a tag or another branch on a
 * commit in the graph is still worth seeing. A commit that keeps every
 * label is the same object, and with nothing hidden so is the list.
 */
export function withoutLabels(commits: Commit[], hidden: ReadonlySet<string>): Commit[] {
  if (hidden.size === 0) return commits
  const gone = (r: Ref) => hidden.has(labelRef(r))
  return commits.map((c) => (c.refs?.some(gone) ? { ...c, refs: c.refs.filter((r) => !gone(r)) } : c))
}
