import { describe, expect, it } from 'vitest'
import { lastVisit, rememberVisit, returnTo, searchFor, type HistoryVisit } from './lastSearch'
import { WIP } from './useHistoryRows'

const visit = (v: Partial<HistoryVisit>): HistoryVisit => ({ q: '', selected: 'a', chosen: true, head: 'h', ...v })

describe('searchFor', () => {
  it('returns the search the commit was last selected in', () => {
    rememberVisit('a', visit({ q: 'fix', selected: 'abc' }))
    expect(searchFor('a', 'abc')).toBe('fix')
  })

  it('matches a commit shown by default too', () => {
    rememberVisit('a2', visit({ q: 'fix', selected: 'abc', chosen: false }))
    expect(searchFor('a2', 'abc')).toBe('fix')
  })

  it('returns no search for another commit or repository', () => {
    rememberVisit('b', visit({ q: 'fix', selected: 'abc' }))
    expect(searchFor('b', 'def')).toBe('')
    expect(searchFor('c', 'abc')).toBe('')
  })
})

describe('lastVisit', () => {
  it('returns the history last shown in the repository', () => {
    rememberVisit('d', visit({ selected: WIP }))
    rememberVisit('d', visit({ q: 'fix', selected: 'abc' }))
    expect(lastVisit('d')).toMatchObject({ q: 'fix', selected: 'abc' })
    expect(lastVisit('e')).toBeUndefined()
  })
})

describe('returnTo', () => {
  const now = { head: 'h', clean: false }

  it('goes to the default history when it has not been shown', () => {
    expect(returnTo(undefined, now)).toEqual({})
  })

  it('returns to a chosen commit and its search', () => {
    expect(returnTo(visit({ q: 'fix', selected: 'a' }), now)).toEqual({ commit: 'a', q: 'fix' })
  })

  it('follows HEAD when the commit was only shown by default', () => {
    expect(returnTo(visit({ selected: 'h', chosen: false }), { head: 'h2', clean: false })).toEqual({ commit: undefined, q: undefined })
  })

  it('follows HEAD when the chosen commit was HEAD and HEAD has moved', () => {
    expect(returnTo(visit({ selected: 'h' }), { head: 'h2', clean: false }).commit).toBeUndefined()
    expect(returnTo(visit({ selected: 'h' }), now).commit).toBe('h')
  })

  it('returns to the working copy row only while there are changes', () => {
    expect(returnTo(visit({ selected: WIP }), now).commit).toBe(WIP)
    expect(returnTo(visit({ selected: WIP }), { head: 'h2', clean: true }).commit).toBeUndefined()
  })
})
