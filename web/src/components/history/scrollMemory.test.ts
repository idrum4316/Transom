import { describe, expect, it } from 'vitest'
import { restoreStep, ScrollMemory } from './scrollMemory'

describe('ScrollMemory', () => {
  it('recalls the offset for the commit it was left on', () => {
    const m = new ScrollMemory()
    m.save('repo\n', 3000, 'a3')
    expect(m.recall('repo\n', 'a3')).toBe(3000)
  })

  it('does not recall it when another commit is selected', () => {
    const m = new ScrollMemory()
    m.save('repo\n', 3000, 'a3')
    expect(m.recall('repo\n', '5d')).toBeNull()
  })

  it('keeps each key apart', () => {
    const m = new ScrollMemory()
    m.save('repo\n', 3000, 'a3')
    m.save('repo\nfix', 120, 'a3')
    expect(m.recall('repo\nfix', 'a3')).toBe(120)
    expect(m.recall('other\n', 'a3')).toBeNull()
  })

  it('keeps the latest save', () => {
    const m = new ScrollMemory()
    m.save('repo\n', 3000, 'a3')
    m.save('repo\n', 800, '5d')
    expect(m.recall('repo\n', 'a3')).toBeNull()
    expect(m.recall('repo\n', '5d')).toBe(800)
  })
})

describe('restoreStep', () => {
  it('scrolls once the list reaches the target', () => {
    expect(restoreStep(3000, 3000, true)).toBe('scroll')
    expect(restoreStep(3000, 9000, false)).toBe('scroll')
  })

  it('loads more rows while the list is too short', () => {
    expect(restoreStep(3000, 1200, true)).toBe('load')
  })

  it('settles when there is nothing more to load', () => {
    expect(restoreStep(3000, 1200, false)).toBe('settle')
  })
})
