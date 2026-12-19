import { describe, expect, it } from 'vitest'
import type { FileStatus, Submodule } from '../api/types'
import { canDiscard, isRepo, repoChange, submoduleNotes, wholeChange } from './submodule'

const file: FileStatus = { path: 'src/a.ts', unstaged: 'modified' }
const moved: FileStatus = { path: 'vendor/lib', unstaged: 'modified', submodule: { commit: true } }
const dirty: FileStatus = { path: 'vendor/lib', unstaged: 'modified', submodule: { modified: true, untracked: true } }
const nested: FileStatus = { path: 'tools/nested', unstaged: 'untracked', nested: true }

describe('repoChange', () => {
  it('leaves files to the plain chip', () => {
    expect(repoChange(file, false)).toBeUndefined()
    expect(isRepo(file)).toBe(false)
  })

  it('names what changed in a submodule, in git status words', () => {
    expect(repoChange(moved, false)).toEqual({ label: 'new commits', title: 'Submodule with new commits' })
    expect(repoChange(dirty, false)).toEqual({
      label: 'modified content',
      title: 'Submodule with modified content, untracked content',
    })
    expect(repoChange({ ...dirty, submodule: { untracked: true } }, false)?.label).toBe('untracked content')
  })

  it('calls a staged submodule change new commits', () => {
    expect(repoChange({ path: 'vendor/lib', staged: 'modified', submodule: {} }, true)?.label).toBe('new commits')
  })

  it('leaves an added or removed submodule to the new and deleted chips', () => {
    expect(repoChange({ path: 'vendor/lib', staged: 'added', submodule: {} }, true)).toBeUndefined()
    expect(repoChange({ path: 'vendor/lib', unstaged: 'deleted', submodule: {} }, false)).toBeUndefined()
  })

  it('marks a nested repository', () => {
    expect(repoChange(nested, false)?.label).toBe('repository')
    expect(isRepo(nested) && isRepo(moved)).toBe(true)
  })
})

describe('wholeChange', () => {
  it('lets files and submodules on another commit be staged and discarded', () => {
    expect(wholeChange(file, false)).toBe(true)
    expect(wholeChange(moved, false)).toBe(true)
    expect(wholeChange({ ...moved, submodule: { commit: true, modified: true } }, false)).toBe(true)
  })

  it('holds back changes that belong inside a submodule, and nested repositories', () => {
    expect(wholeChange(dirty, false)).toBe(false)
    expect(wholeChange(nested, false)).toBe(false)
  })

  it('always lets a staged change be unstaged, and a conflict be resolved', () => {
    expect(wholeChange({ ...dirty, staged: 'modified' }, true)).toBe(true)
    expect(wholeChange({ ...dirty, conflict: true }, false)).toBe(true)
  })

  it('lets a submodule whose folder was removed be put back', () => {
    expect(wholeChange({ path: 'vendor/lib', unstaged: 'deleted', submodule: {} }, false)).toBe(true)
  })
})

describe('canDiscard', () => {
  it('lets every unstaged change that can be discarded whole be discarded', () => {
    expect(canDiscard(file)).toBe(true)
    expect(canDiscard(moved)).toBe(true)
    expect(canDiscard({ path: 'new.txt', unstaged: 'untracked' })).toBe(true)
  })

  it('holds back staged-only files, conflicts, nested repositories and changes inside a submodule', () => {
    expect(canDiscard({ path: 'b.ts', staged: 'modified' })).toBe(false)
    expect(canDiscard({ path: 'c.ts', unstaged: 'modified', conflict: true })).toBe(false)
    expect(canDiscard(nested)).toBe(false)
    expect(canDiscard(dirty)).toBe(false)
  })
})

describe('submoduleNotes', () => {
  const at = (head: string): Submodule => ({ path: 'vendor/lib', registered: true, recorded: 'aaa', head })

  it('says nothing of a submodule at its recorded commit with nothing changed inside', () => {
    expect(submoduleNotes(at('aaa'))).toEqual([])
  })

  it('gives the commit checked out beside the recorded one', () => {
    expect(submoduleNotes(at('bbb'))).toEqual([{ head: 'bbb', recorded: 'aaa' }])
  })

  it('names changes inside in git status words', () => {
    expect(submoduleNotes({ ...at('aaa'), modified: true, untracked: true })).toEqual([
      'modified content',
      'untracked content',
    ])
    expect(submoduleNotes({ ...at('bbb'), untracked: true })).toEqual([
      { head: 'bbb', recorded: 'aaa' },
      'untracked content',
    ])
  })

  it('marks one not checked out, with no commit to compare', () => {
    expect(submoduleNotes({ path: 'vendor/lib', registered: true, recorded: 'aaa' })).toEqual(['not checked out'])
  })

  it('marks one .gitmodules has no entry for', () => {
    expect(submoduleNotes({ ...at('aaa'), registered: false })).toEqual(['not registered'])
  })

  it('marks a conflict, which has no recorded commit to compare', () => {
    expect(submoduleNotes({ ...at('bbb'), recorded: '', conflict: true })).toEqual(['conflict'])
  })
})
