import { describe, expect, it } from 'vitest'
import type { Refs } from '../api/types'
import {
  baseName,
  branchComparison,
  explain,
  keepsComparison,
  loadedRange,
  pickCommit,
  pickedComparison,
  revFor,
  revName,
} from './compare'

const hash = 'abcdef0123'.repeat(4)

const refs = {
  branches: [{ name: 'main' }, { name: 'v1' }],
  remotes: [{ name: 'origin', branches: [{ name: 'origin/main' }] }],
  tags: [{ name: 'v1' }, { name: 'v2' }],
} as unknown as Refs

describe('revName and revFor', () => {
  it('shows refs by short name and hashes cut short', () => {
    expect(revName('refs/heads/feature/x')).toBe('feature/x')
    expect(revName('refs/remotes/origin/main')).toBe('origin/main')
    expect(revName(hash)).toBe('abcdef0')
    expect(revName('main~3')).toBe('main~3')
  })

  it('finds the ref a name stands for, a branch before a tag', () => {
    expect(revFor(' main ', refs)).toBe('refs/heads/main')
    expect(revFor('origin/main', refs)).toBe('refs/remotes/origin/main')
    expect(revFor('v1', refs)).toBe('refs/heads/v1')
    expect(revFor('v2', refs)).toBe('refs/tags/v2')
    expect(revFor('main~3', refs)).toBe('main~3')
    expect(revFor('main', undefined)).toBe('main')
  })
})

describe('branchComparison', () => {
  const on = (branch: string) => ({ branch, defaultBranch: 'main' })

  it('compares with the checked-out branch', () => {
    expect(branchComparison('refs/heads/b', on('a'))).toEqual({ from: 'refs/heads/a', to: 'refs/heads/b' })
    expect(branchComparison('refs/remotes/origin/a', on('a'))).toEqual({
      from: 'refs/heads/a',
      to: 'refs/remotes/origin/a',
    })
  })

  it('always compares from the default branch', () => {
    const want = { from: 'refs/heads/main', to: 'refs/heads/a' }
    expect(branchComparison('refs/heads/main', on('a'))).toEqual(want)
    expect(branchComparison('refs/heads/a', on('a'))).toEqual(want)
    expect(branchComparison('refs/heads/a', on('main'))).toEqual(want)
  })

  it('has nothing to compare the default branch with while it is checked out', () => {
    expect(branchComparison('refs/heads/main', on('main'))).toBeUndefined()
  })

  it('compares with a detached HEAD', () => {
    expect(branchComparison('refs/heads/a', on(''))).toEqual({ from: 'HEAD', to: 'refs/heads/a' })
  })
})

describe('pickedComparison', () => {
  const rows = new Map([
    ['new', 0],
    ['old', 5],
  ])

  it('goes from the lower row to the upper, whichever was picked first', () => {
    const want = { from: 'old', to: 'new', mode: 'direct' }
    expect(pickedComparison('new', 'old', false, rows)).toEqual(want)
    expect(pickedComparison('old', 'new', false, rows)).toEqual(want)
  })

  it('takes a commit that is not loaded to be older', () => {
    expect(pickedComparison('gone', 'old', true, rows)).toEqual({ from: 'gone', to: 'old', mode: 'range' })
  })
})

describe('pickCommit', () => {
  it('selects one commit, a second to compare, or a range', () => {
    expect(pickCommit({ commit: 'a', vs: 'b' }, 'c', 'only')).toEqual({ commit: 'c' })
    expect(pickCommit({ commit: '' }, 'c', 'range')).toEqual({ commit: 'c' })
    expect(pickCommit({ commit: 'a' }, 'b', 'compare')).toEqual({ commit: 'a', vs: 'b', range: false })
    expect(pickCommit({ commit: 'a', vs: 'b' }, 'c', 'range')).toEqual({ commit: 'a', vs: 'c', range: true })
  })

  it('leaves one selected when either is picked again', () => {
    expect(pickCommit({ commit: 'a', vs: 'b' }, 'b', 'compare')).toEqual({ commit: 'a' })
    expect(pickCommit({ commit: 'a', vs: 'b' }, 'a', 'compare')).toEqual({ commit: 'a' })
    // Shift-click on the second makes a range of the two.
    expect(pickCommit({ commit: 'a', vs: 'b' }, 'b', 'range')).toEqual({ commit: 'a', vs: 'b', range: true })
  })
})

describe('keepsComparison', () => {
  it('holds for either commit compared and those between, and only while comparing', () => {
    const none = new Set<string>()
    expect(keepsComparison({ commit: 'a', vs: 'b' }, none, 'a')).toBe(true)
    expect(keepsComparison({ commit: 'a', vs: 'b' }, none, 'b')).toBe(true)
    expect(keepsComparison({ commit: 'a', vs: 'b' }, new Set(['c']), 'c')).toBe(true)
    expect(keepsComparison({ commit: 'a', vs: 'b' }, none, 'c')).toBe(false)
    expect(keepsComparison({ commit: 'a' }, none, 'a')).toBe(false)
  })
})

describe('loadedRange', () => {
  // tip merges side into c; side and b both come from a.
  const commits = [
    { hash: 'other', parents: ['a'] },
    { hash: 'tip', parents: ['c', 'side'] },
    { hash: 'c', parents: ['b'] },
    { hash: 'side', parents: ['a'] },
    { hash: 'b', parents: ['a'] },
    { hash: 'a', parents: ['root'] },
    { hash: 'root', parents: [] },
  ]

  it('takes in what leads to the tip but not to the base', () => {
    expect([...loadedRange(commits, { base: 'b', to: 'tip' })]).toEqual(['tip', 'c', 'side'])
    expect([...loadedRange(commits, { base: 'empty tree', to: 'c' })]).toEqual(['c', 'b', 'a', 'root'])
  })

  it('makes do with the commits loaded so far', () => {
    expect([...loadedRange(commits.slice(0, 3), { base: 'a', to: 'tip' })]).toEqual(['tip', 'c'])
  })
})

describe('baseName', () => {
  it('names the old side of the file changes', () => {
    expect(baseName({ mode: 'range', base: hash, from: 'f' }, 'x')).toBe('parent of x')
    expect(baseName({ mode: 'range', base: '4b825dc642cb6eb9a060e54bf8d69288fbee4904', from: 'f' }, 'x')).toBe('nothing')
    expect(baseName({ mode: 'direct', base: 'f', from: 'f' }, 'x')).toBe('x')
    expect(baseName({ mode: 'merge-base', base: hash, from: 'f' }, 'x')).toBe('abcdef0, where they diverged')
  })
})

describe('explain', () => {
  it('says when the comparison is not the one asked for', () => {
    expect(explain({ mode: 'direct' }, 'direct', 'a', 'b')).toBe('How b differs from a.')
    expect(explain({ mode: 'direct' }, 'range', 'a', 'b')).toContain('no range')
    expect(explain({ mode: 'direct' }, 'merge-base', 'a', 'b')).toContain('share no history')
  })
})
