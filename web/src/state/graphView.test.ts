import { afterEach, describe, expect, it, vi } from 'vitest'
import { chosenView, parseView, pruneView, requestedView, toggled, updateView } from './graphView'

describe('parseView', () => {
  it('starts with nothing chosen', () => {
    expect(parseView(null)).toEqual({ scope: undefined, hide: [], show: [] })
  })

  it('keeps what it knows and drops the rest', () => {
    const v = parseView(JSON.stringify({ scope: 'everything', hide: ['topic', 3], show: 'refs/tags/v1' }))
    expect(v).toEqual({ scope: undefined, hide: ['topic'], show: [] })
    expect(parseView('{not json').hide).toEqual([])
    expect(parseView('null').show).toEqual([])
  })

  it('reads a stored choice', () => {
    const stored = { scope: 'local', hide: ['old'], show: ['refs/remotes/origin/fix'] }
    expect(parseView(JSON.stringify(stored))).toEqual(stored)
  })
})

describe('requestedView', () => {
  it('leaves the scope to the server until one is chosen', () => {
    expect(requestedView({ hide: [], show: [] }).scope).toBe('auto')
    expect(requestedView({ scope: 'current', hide: [], show: [] }).scope).toBe('current')
  })
})

describe('updateView', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps each repository its own choice, across reloads', () => {
    const stored = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => stored.set(k, v),
    })

    const before = chosenView('a')
    expect(chosenView('a')).toBe(before)
    updateView('a', (v) => ({ ...v, scope: 'local', show: toggled(v.show, 'refs/tags/v1') }))
    expect(chosenView('a')).toEqual({ scope: 'local', hide: [], show: ['refs/tags/v1'] })
    expect(chosenView('b').scope).toBeUndefined()
    expect(parseView(stored.get('transom.graph.a') ?? null)).toEqual(chosenView('a'))

    // A change that changes nothing is not stored.
    stored.clear()
    updateView('a', (v) => v)
    expect(stored.size).toBe(0)
  })
})

describe('pruneView', () => {
  const v = { scope: 'all' as const, hide: ['old', 'topic'], show: ['refs/tags/v1', 'refs/remotes/origin/gone'] }

  it('drops hidden branches and added refs that are gone', () => {
    const branches = new Set(['main', 'topic'])
    const refs = new Set(['refs/heads/main', 'refs/heads/topic', 'refs/tags/v1'])
    expect(pruneView(v, branches, refs)).toEqual({ scope: 'all', hide: ['topic'], show: ['refs/tags/v1'] })
  })

  it('keeps the same view when everything is still there', () => {
    const branches = new Set(['old', 'topic'])
    const refs = new Set(['refs/tags/v1', 'refs/remotes/origin/gone'])
    expect(pruneView(v, branches, refs)).toBe(v)
  })
})

describe('toggled', () => {
  it('adds what is missing and removes what is there', () => {
    expect(toggled(['a'], 'b')).toEqual(['a', 'b'])
    expect(toggled(['a', 'b'], 'a')).toEqual(['b'])
  })
})
