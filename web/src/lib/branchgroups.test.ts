import { describe, expect, it } from 'vitest'
import type { Branch } from '../api/types'
import { branchPrefix, groupBranches, type BranchEntry } from './branchgroups'

const branch = (name: string): Branch => ({
  name,
  hash: name,
  ahead: 0,
  behind: 0,
  date: 0,
  subject: '',
})

/** The entries as names, a group as "prefix/[names]". */
const shape = (entries: BranchEntry[]) =>
  entries.map((e) => ('branch' in e ? e.branch.name : `${e.prefix}/[${e.branches.map((b) => b.name).join(' ')}]`))

describe('branchPrefix', () => {
  it('is the part before the first slash', () => {
    expect(branchPrefix('feature/login')).toBe('feature')
    expect(branchPrefix('chris/fix/typo')).toBe('chris')
    expect(branchPrefix('main')).toBeUndefined()
  })
})

describe('groupBranches', () => {
  it('groups branches that share a prefix where the first of them stood', () => {
    const names = ['main', 'develop', 'feature/a', 'feature/b', 'fix/x', 'fix/y', 'fix/z', 'zed']
    expect(shape(groupBranches(names.map(branch), 'main'))).toEqual([
      'main',
      'develop',
      'feature/[feature/a feature/b]',
      'fix/[fix/x fix/y fix/z]',
      'zed',
    ])
  })

  it('leaves a prefix only one branch has as a plain branch', () => {
    const names = ['main', 'feature/a', 'feature/b', 'fix/x']
    expect(shape(groupBranches(names.map(branch), 'main'))).toEqual(['main', 'feature/[feature/a feature/b]', 'fix/x'])
  })

  it('groups by the first slash only', () => {
    const names = ['main', 'chris/a', 'chris/fix/b', 'chris/fix/c']
    expect(shape(groupBranches(names.map(branch), 'main'))).toEqual(['main', 'chris/[chris/a chris/fix/b chris/fix/c]'])
  })

  it('keeps the default branch out of the group its prefix names', () => {
    const names = ['release/main', 'release/1.0', 'release/2.0', 'topic']
    expect(shape(groupBranches(names.map(branch), 'release/main'))).toEqual([
      'release/main',
      'release/[release/1.0 release/2.0]',
      'topic',
    ])
    // With the default branch left out, the prefix has too few branches to group.
    expect(shape(groupBranches(['release/main', 'release/1.0'].map(branch), 'release/main'))).toEqual([
      'release/main',
      'release/1.0',
    ])
  })

  it('does not take names that only start the same for a prefix', () => {
    const names = ['main', 'feature-x', 'feature/a', 'feature/b', 'featurez']
    expect(shape(groupBranches(names.map(branch), 'main'))).toEqual([
      'main',
      'feature-x',
      'feature/[feature/a feature/b]',
      'featurez',
    ])
  })
})
