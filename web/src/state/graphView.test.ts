import { afterEach, describe, expect, it, vi } from 'vitest'
import { chosenView, parseView, requestedView, toggled, updateView } from './graphView'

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
  })
})

describe('toggled', () => {
  it('adds what is missing and removes what is there', () => {
    expect(toggled(['a'], 'b')).toEqual(['a', 'b'])
    expect(toggled(['a', 'b'], 'a')).toEqual(['b'])
  })
})
