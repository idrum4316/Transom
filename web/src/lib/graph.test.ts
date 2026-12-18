import { describe, expect, it } from 'vitest'
import { edgePath, foldLayout, layoutGraph, type GraphCommit } from './graph'

const opts = {
  colorFor: (hash: string) => ({ a3: 'violet', '5d': 'teal', '9f': 'blue', '41': 'amber' })[hash],
  fallbackColor: (col: number) => `lane${col}`,
}

// The history drawn in the design mockup, newest first.
const mockup: GraphCommit[] = [
  { hash: 'wip', parents: ['a3'] },
  { hash: 'a3', parents: ['7b'] }, // HEAD, feature/checkout-v2
  { hash: '5d', parents: ['0c'] }, // feature/search-index
  { hash: '7b', parents: ['e8'] },
  { hash: '0c', parents: ['2a'] },
  { hash: 'e8', parents: ['b6', '9f'] }, // merge main into checkout-v2
  { hash: '9f', parents: ['c5', '41'] }, // main: merge of fix/session-timeout
  { hash: '41', parents: ['d0'] }, // fix/session-timeout
  { hash: 'b6', parents: ['6f'] },
  { hash: '2a', parents: ['c5'] },
  { hash: 'c5', parents: ['d0'] },
  { hash: 'd0', parents: ['6f'] },
  { hash: '6f', parents: ['18'] },
  { hash: '18', parents: [] },
]

describe('layoutGraph', () => {
  const g = layoutGraph(mockup, { ...opts, trunk: '9f', dashedFrom: 'wip' })
  const col = (hash: string) => g.nodes[mockup.findIndex((c) => c.hash === hash)].col

  it('keeps the trunk in column 0 and gives each branch its own lane', () => {
    expect(mockup.map((c) => col(c.hash))).toEqual([1, 1, 2, 1, 2, 1, 0, 3, 1, 2, 0, 0, 0, 0])
    expect(g.columns).toBe(4)
  })

  it('colours commits by the branch that owns their line', () => {
    const color = (hash: string) => g.nodes[mockup.findIndex((c) => c.hash === hash)].color
    expect(color('wip')).toBe('lane1')
    expect(color('5d')).toBe('teal')
    expect(color('0c')).toBe('teal')
    expect(color('9f')).toBe('blue')
    expect(color('6f')).toBe('blue')
    expect(color('41')).toBe('amber')
  })

  it('draws merge edges in the colour of the line they join', () => {
    const merge = g.edges.find((e) => e.r1 === 5 && e.r2 === 6)
    expect(merge).toMatchObject({ c1: 1, c2: 0, via: 0, color: 'blue' })
    const branchOut = g.edges.find((e) => e.r1 === 6 && e.r2 === 7)
    expect(branchOut).toMatchObject({ c1: 0, c2: 3, via: 3, color: 'amber' })
  })

  it('runs a branch down its own lane until it reaches its fork point', () => {
    const fork = g.edges.find((e) => e.r1 === 8 && e.r2 === 12)
    expect(fork).toMatchObject({ c1: 1, via: 1, c2: 0 })
    expect(edgePath(fork!)).toBe('M40 306 V414 C40 434 20 430 20 450')
  })

  it('marks only the edge from the uncommitted row as dashed', () => {
    expect(g.edges.filter((e) => e.dashed)).toEqual([expect.objectContaining({ r1: 0, r2: 1 })])
  })

  it('reports the rows each line covers', () => {
    const amber = g.lines.find((l) => l.color === 'amber')
    expect(amber).toMatchObject({ col: 3, start: 7, end: 7, open: false })
    // Ends at its oldest commit, not at the fork point it curves into.
    const teal = g.lines.find((l) => l.color === 'teal')
    expect(teal).toMatchObject({ col: 2, start: 2, end: 9, open: false })
    const checkout = g.lines.find((l) => l.color === 'lane1')
    expect(checkout).toMatchObject({ col: 1, start: 0, end: 8, open: false })
    const trunkLine = g.lines.find((l) => l.color === 'blue')
    expect(trunkLine).toMatchObject({ col: 0, start: 6, end: 13, open: false })
  })
})

describe('layoutGraph edge cases', () => {
  it('uses column 0 when there is no trunk', () => {
    const g = layoutGraph(
      [
        { hash: 'b', parents: ['a'] },
        { hash: 'a', parents: [] },
      ],
      opts,
    )
    expect(g.nodes.map((n) => n.col)).toEqual([0, 0])
  })

  it('leaves edges open when a parent is not loaded', () => {
    const g = layoutGraph([{ hash: 'b', parents: ['a'] }], opts)
    expect(g.edges).toEqual([expect.objectContaining({ r1: 0, r2: 1, c2: 0 })])
    expect(g.lines[0]).toMatchObject({ start: 0, end: 1, open: true })
  })

  it('lets two branches share a fork point', () => {
    const g = layoutGraph(
      [
        { hash: 'x', parents: ['base'] },
        { hash: 'y', parents: ['base'] },
        { hash: 'base', parents: [] },
      ],
      opts,
    )
    expect(g.nodes.map((n) => n.col)).toEqual([0, 1, 0])
    expect(g.edges).toHaveLength(2)
  })

  it('handles an octopus merge', () => {
    const g = layoutGraph(
      [
        { hash: 'm', parents: ['a', 'b', 'c'] },
        { hash: 'a', parents: [] },
        { hash: 'b', parents: [] },
        { hash: 'c', parents: [] },
      ],
      opts,
    )
    expect(g.nodes.map((n) => n.col)).toEqual([0, 0, 1, 2])
    expect(g.edges).toHaveLength(3)
  })
})

describe('foldLayout', () => {
  // Six one-commit branches off the root beside the trunk: seven columns.
  const wide: GraphCommit[] = [
    { hash: 'm', parents: ['root'] },
    ...[0, 1, 2, 3, 4, 5].map((i) => ({ hash: `b${i}`, parents: ['root'] })),
    { hash: 'root', parents: [] },
  ]
  const g = layoutGraph(wide, { ...opts, trunk: 'm' })

  it('leaves a graph that fits alone', () => {
    expect(g.columns).toBe(7)
    const f = foldLayout(g, 7)
    expect(f.folded).toBe(0)
    expect(f.nodes).toBe(g.nodes)
  })

  it('draws the columns that do not fit as the last one', () => {
    const f = foldLayout(g, 4)
    expect(f.columns).toBe(4)
    expect(f.folded).toBe(4)
    expect(f.nodes.map((n) => n.col)).toEqual([0, 1, 2, 3, 3, 3, 3, 0])
    expect(f.nodes.map((n) => n.folded ?? false)).toEqual([false, false, false, true, true, true, true, false])
    // Commits keep their colour; only what runs down the shared column is folded.
    expect(f.nodes[4].color).toBe(g.nodes[4].color)
    expect(f.edges.find((e) => e.r1 === 2)).toEqual(g.edges.find((e) => e.r1 === 2))
    expect(f.edges.find((e) => e.r1 === 5)).toMatchObject({ c1: 3, via: 3, c2: 0, folded: true })
  })

  it('gives the shared column one band for the rows its lines cover', () => {
    const bands = foldLayout(g, 4).lines.filter((l) => l.folded)
    expect(bands).toEqual([expect.objectContaining({ col: 3, start: 3, end: 6 })])
  })
})
