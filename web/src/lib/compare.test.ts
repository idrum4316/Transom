import { describe, expect, it } from 'vitest'
import type { Refs } from '../api/types'
import { branchComparison, explain, pickedComparison, revFor, revName } from './compare'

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

describe('explain', () => {
  it('says when the comparison is not the one asked for', () => {
    expect(explain({ mode: 'direct' }, 'direct', 'a', 'b')).toBe('How b differs from a.')
    expect(explain({ mode: 'direct' }, 'range', 'a', 'b')).toContain('no range')
    expect(explain({ mode: 'direct' }, 'merge-base', 'a', 'b')).toContain('share no history')
  })
})
