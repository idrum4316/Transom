import { describe, expect, it } from 'vitest'
import type { Branch, Commit, GraphScope, Ref, Refs } from '../api/types'
import {
  canToggle,
  changedRefs,
  followedRefs,
  graphRefs,
  labelRef,
  onlyRef,
  toggleRef,
  withoutLabels,
  type RefChoice,
} from './followed'
import shared from './followed.cases.json'

const branch = (name: string, upstream?: string, current = false): Branch => ({
  name,
  hash: name,
  upstream,
  ahead: 0,
  behind: 0,
  current,
  date: 0,
  subject: '',
})

/** Refs with these branches, remote branches by remote, and tags. */
function makeRefs(branches: Branch[], remotes: Record<string, string[]>, tags: string[]): Refs {
  return {
    head: 'main',
    defaultBranch: 'main',
    defaultScope: 'all',
    branches,
    remotes: Object.entries(remotes).map(([name, bs]) => ({
      name,
      url: `example.com/${name}`,
      configUrl: `https://example.com/${name}.git`,
      branches: bs.map((b) => ({ name: `${name}/${b}`, branch: b, hash: b, date: 0, subject: '' })),
    })),
    tags: tags.map((t) => ({ name: t, hash: t, date: 0, subject: '' })),
    stashes: [],
  }
}

// The refs of the repository in TestGraphView, in internal/git: main
// (current) and also-main track origin/main, topic tracks origin/topic,
// local-only tracks nothing, theirs is only on the remote, and v1 is a tag.
const refs = makeRefs(
  shared.branches.map((b) => branch(b.name, b.upstream, b.current)),
  shared.remotes,
  shared.tags,
)

const none: RefChoice = { hide: [], show: [] }
const sorted = (s: Iterable<string>) => [...s].sort()
const followed = (scope: GraphScope, choice: RefChoice, r = refs) => sorted(followedRefs(scope, choice, r))

const heads = (...names: string[]) => names.map((n) => `refs/heads/${n}`)
const remotes = (...names: string[]) => names.map((n) => `refs/remotes/origin/${n}`)

describe('followedRefs', () => {
  // The cases logRevs is tested on, so that the two agree.
  for (const c of shared.cases) {
    it(c.name, () => {
      const choice = { hide: c.hide ?? [], show: c.show ?? [] }
      expect(followed(c.scope as GraphScope, choice)).toEqual(sorted(c.follows))
    })
  }
})

describe('toggleRef', () => {
  it('takes a ref out and puts it back as it was', () => {
    const hidden = toggleRef('all', none, refs, 'refs/heads/topic')
    expect(hidden).toEqual({ hide: heads('topic'), show: [] })
    expect(toggleRef('all', hidden!, refs, 'refs/heads/topic')).toEqual(none)
  })

  it('adds a ref the scope leaves out', () => {
    expect(toggleRef('local', none, refs, 'refs/tags/v1')).toEqual({ hide: [], show: ['refs/tags/v1'] })
    // origin/topic stays out with topic until it is added on its own.
    const v = { hide: heads('topic'), show: [] }
    expect(toggleRef('all', v, refs, 'refs/remotes/origin/topic')).toEqual({ ...v, show: remotes('topic') })
  })

  it('keeps a ref hidden for the scopes where that counts', () => {
    // topic, hidden under all, shown and taken out again under current
    const v = { hide: heads('topic'), show: [] }
    const shown = toggleRef('current', v, refs, 'refs/heads/topic')
    expect(shown).toEqual({ hide: heads('topic'), show: heads('topic') })
    expect(toggleRef('current', shown!, refs, 'refs/heads/topic')).toEqual(v)
    // origin/theirs, hidden under all, added and taken out again under local
    const w = { hide: remotes('theirs'), show: [] }
    const added = toggleRef('local', w, refs, 'refs/remotes/origin/theirs')
    expect(added).toEqual({ hide: remotes('theirs'), show: remotes('theirs') })
    expect(toggleRef('local', added!, refs, 'refs/remotes/origin/theirs')).toEqual(w)
  })

  it('cannot take the current branch out under current', () => {
    expect(toggleRef('current', none, refs, 'refs/heads/main')).toBeUndefined()
    expect(toggleRef('current', none, refs, 'refs/remotes/origin/main')).toBeUndefined()
    expect(toggleRef('current', none, refs, 'refs/heads/topic')).toEqual({ hide: [], show: heads('topic') })
  })

  it('leaves the graph something to follow', () => {
    const lone = makeRefs([branch('main', undefined, true)], {}, [])
    expect(toggleRef('all', none, lone, 'refs/heads/main')).toBeUndefined()
    // A detached HEAD is followed whatever is hidden.
    expect(toggleRef('all', none, { ...lone, branches: [branch('main')] }, 'refs/heads/main')).toEqual({
      hide: heads('main'),
      show: [],
    })
  })
})

describe('canToggle', () => {
  it('agrees with toggleRef', () => {
    const tracked = makeRefs([branch('main', 'origin/main', true)], { origin: ['main'] }, [])
    const cases: [GraphScope, RefChoice, Refs][] = [
      ['all', none, refs],
      ['local', { hide: heads('topic', 'also-main', 'local-only'), show: [] }, refs],
      ['current', { hide: [], show: ['refs/tags/v1'] }, refs],
      ['all', none, tracked],
      ['local', none, tracked],
    ]
    for (const [scope, choice, r] of cases) {
      const now = followedRefs(scope, choice, r)
      for (const ref of graphRefs(r).keys()) {
        expect(canToggle(scope, choice, r, now, ref), `${scope} ${ref}`).toBe(
          toggleRef(scope, choice, r, ref) !== undefined,
        )
      }
    }
  })
})

describe('onlyRef', () => {
  const only = (scope: GraphScope, ref: string) => followed(scope, onlyRef(scope, refs, ref)!)

  it('follows a local branch and what it tracks', () => {
    expect(only('all', 'refs/heads/topic')).toEqual(sorted([...heads('topic'), ...remotes('topic')]))
    expect(only('local', 'refs/heads/main')).toEqual(sorted([...heads('main'), ...remotes('main')]))
  })

  it('follows one remote branch or tag', () => {
    expect(only('all', 'refs/remotes/origin/topic')).toEqual(remotes('topic'))
    expect(only('local', 'refs/tags/v1')).toEqual(['refs/tags/v1'])
  })

  it('hides local branches rather than each ref they track', () => {
    expect(onlyRef('all', refs, 'refs/tags/v1')).toEqual({
      hide: [...heads('main', 'topic', 'also-main', 'local-only'), ...remotes('theirs')],
      show: [],
    })
  })

  it('does nothing under current', () => {
    expect(onlyRef('current', refs, 'refs/heads/topic')).toBeUndefined()
  })
})

describe('changedRefs', () => {
  const changed = (scope: GraphScope, choice: RefChoice) => {
    const c = changedRefs(scope, choice, refs)
    return { hidden: sorted(c.hidden), added: sorted(c.added) }
  }

  it('finds what is hidden from the scope and added to it', () => {
    expect(changed('all', none)).toEqual({ hidden: [], added: [] })
    expect(changed('all', { hide: heads('topic'), show: [] })).toEqual({
      hidden: [...heads('topic'), ...remotes('topic')],
      added: [],
    })
    expect(changed('local', { hide: [], show: ['refs/tags/v1'] })).toEqual({ hidden: [], added: ['refs/tags/v1'] })
    // What is hidden does not count under current.
    expect(changed('current', { hide: heads('main'), show: [] })).toEqual({ hidden: [], added: [] })
  })

  it('does not count what the scope leaves out as hidden', () => {
    expect(changed('local', none).hidden).toEqual([])
    expect(changed('current', none).hidden).toEqual([])
  })
})

describe('labelRef', () => {
  it('names each kind of label in full', () => {
    expect(labelRef({ name: 'topic', type: 'head' })).toBe('refs/heads/topic')
    expect(labelRef({ name: 'origin/topic', type: 'remote' })).toBe('refs/remotes/origin/topic')
    expect(labelRef({ name: 'v1', type: 'tag' })).toBe('refs/tags/v1')
  })
})

describe('withoutLabels', () => {
  const commit = (hash: string, refs?: Ref[]): Commit => ({
    hash,
    parents: [],
    author: 'A',
    email: 'a@example.com',
    date: 0,
    subject: hash,
    refs,
  })
  it('drops labels by full name, and leaves other commits as they were', () => {
    const tip = commit('a', [
      { name: 'topic', type: 'head' },
      { name: 'origin/topic', type: 'remote' },
      { name: 'main', type: 'head', current: true },
      { name: 'topic', type: 'tag' },
    ])
    const other = commit('b', [{ name: 'main', type: 'remote' }])
    const bare = commit('c')
    const hidden = new Set([...heads('topic'), ...remotes('topic')])
    const [a, b, c] = withoutLabels([tip, other, bare], hidden)
    expect(a.refs).toEqual([
      { name: 'main', type: 'head', current: true },
      { name: 'topic', type: 'tag' },
    ])
    expect(b).toBe(other)
    expect(c).toBe(bare)
  })

  it('keeps the labels of refs the scope leaves out', () => {
    // A tag, a remote branch no local branch tracks, and a branch other
    // than the current one, on a commit in the graph.
    const commits = [
      commit('a', [
        { name: 'v1', type: 'tag' },
        { name: 'origin/theirs', type: 'remote' },
        { name: 'topic', type: 'head' },
      ]),
    ]
    for (const scope of ['all', 'local', 'current'] as const) {
      expect(withoutLabels(commits, changedRefs(scope, none, refs).hidden), scope).toBe(commits)
    }
  })
})
