import { describe, expect, it } from 'vitest'
import { lastVisit, rememberSearch, searchFor } from './lastSearch'

describe('searchFor', () => {
  it('returns the search the commit was last selected in', () => {
    rememberSearch('a', 'fix', 'abc')
    expect(searchFor('a', 'abc')).toBe('fix')
  })

  it('returns no search for another commit or repository', () => {
    rememberSearch('b', 'fix', 'abc')
    expect(searchFor('b', 'def')).toBe('')
    expect(searchFor('c', 'abc')).toBe('')
  })
})

describe('lastVisit', () => {
  it('returns the history last shown in the repository', () => {
    rememberSearch('d', '', 'wip')
    rememberSearch('d', 'fix', 'abc')
    expect(lastVisit('d')).toEqual({ q: 'fix', selected: 'abc' })
    expect(lastVisit('e')).toBeUndefined()
  })
})
