// Lays out a commit graph: which column each commit sits in, the edges
// between commits, and the vertical extent of each branch line.
//
// Commits arrive newest first with children before parents (git's
// --date-order). A "lane" is a column reserved for an edge on its way down to
// a commit that has not been reached yet. A "line" is a run of first-parent
// commits that share a column and a colour — one branch's territory.

export interface GraphCommit {
  hash: string
  parents: string[]
}

export interface GraphNode {
  row: number
  col: number
  color: string
  /** In the shared last column of a folded graph. */
  folded?: boolean
}

export interface GraphEdge {
  /** Child commit. */
  r1: number
  c1: number
  /** Parent commit. Equals the commit count when the parent is not loaded. */
  r2: number
  c2: number
  /** Column the edge travels down between the two. */
  via: number
  color: string
  dashed: boolean
  /** Travels down the shared last column of a folded graph. */
  folded?: boolean
}

export interface GraphLine {
  col: number
  color: string
  /** First and last row the line covers. */
  start: number
  end: number
  /** True when the line continues below the loaded commits. */
  open: boolean
  /** Stands for every line in the shared last column of a folded graph, over these rows. */
  folded?: boolean
}

export interface GraphLayout {
  nodes: GraphNode[]
  edges: GraphEdge[]
  lines: GraphLine[]
  columns: number
}

export interface LayoutOptions {
  /**
   * Tip of the trunk. Its first-parent chain always occupies column 0, so
   * the main line stays put no matter which branches are newer.
   */
  trunk?: string
  /** Colour for a line that starts at this commit, when a branch names it. */
  colorFor: (hash: string) => string | undefined
  /** Colour for a line no branch names, given its column. */
  fallbackColor: (col: number) => string
  /** Edges leaving this commit are drawn dashed (the uncommitted-changes row). */
  dashedFrom?: string
}

interface Lane {
  target: string
  line: number
  sources: { row: number; col: number; dashed: boolean }[]
}

export function layoutGraph(commits: GraphCommit[], opts: LayoutOptions): GraphLayout {
  const n = commits.length
  const rowOf = new Map<string, number>()
  commits.forEach((c, i) => rowOf.set(c.hash, i))

  const trunk = new Set<string>()
  for (let h = opts.trunk; h !== undefined && !trunk.has(h); ) {
    trunk.add(h)
    const row = rowOf.get(h)
    h = row === undefined ? undefined : commits[row].parents[0]
  }
  const firstFree = trunk.size > 0 ? 1 : 0

  const lanes: (Lane | null)[] = []
  const lines: GraphLine[] = []
  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  let columns = 0

  const freeLane = () => {
    let i = firstFree
    while (lanes[i]) i++
    return i
  }
  const newLine = (col: number, hash: string) => {
    lines.push({ col, color: opts.colorFor(hash) ?? opts.fallbackColor(col), start: -1, end: -1, open: false })
    return lines.length - 1
  }

  for (let row = 0; row < n; row++) {
    const c = commits[row]
    const waiting: number[] = []
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i]?.target === c.hash) waiting.push(i)
    }

    // Column 0 belongs to the trunk; everything else takes the leftmost
    // lane already heading its way, or a fresh one.
    let col: number
    if (trunk.has(c.hash) && (!lanes[0] || lanes[0].target === c.hash)) col = 0
    else if (waiting.length > 0) col = waiting[0]
    else col = freeLane()

    const own = lanes[col]
    const line = own && own.target === c.hash ? own.line : newLine(col, c.hash)
    if (lines[line].start < 0) lines[line].start = row
    lines[line].end = row
    nodes.push({ row, col, color: lines[line].color })
    columns = Math.max(columns, col + 1)

    for (const i of waiting) {
      const lane = lanes[i]!
      const color = lines[lane.line].color
      for (const s of lane.sources) {
        edges.push({ r1: s.row, c1: s.col, r2: row, c2: col, via: i, color, dashed: s.dashed })
      }
      // A line that arrives from another column curves in here, but the
      // commit it lands on belongs to the parent's line, so its own extent
      // stays at its last commit.
      lanes[i] = null
    }

    const [first, ...others] = c.parents
    if (first !== undefined) {
      lanes[col] = { target: first, line, sources: [{ row, col, dashed: c.hash === opts.dashedFrom }] }
    }
    for (const parent of others) {
      // A merge edge joins a lane already heading to that parent, or opens
      // one. The trunk's column is free above the trunk tip.
      let j = lanes.findIndex((lane) => lane?.target === parent)
      if (j < 0) {
        j = trunk.has(parent) && !lanes[0] ? 0 : freeLane()
        lanes[j] = { target: parent, line: newLine(j, parent), sources: [] }
      }
      lanes[j]!.sources.push({ row, col, dashed: false })
      columns = Math.max(columns, j + 1)
    }
  }

  // Whatever is still waiting has its parent further down, not loaded yet.
  lanes.forEach((lane, i) => {
    if (!lane) return
    const ln = lines[lane.line]
    for (const s of lane.sources) {
      edges.push({ r1: s.row, c1: s.col, r2: n, c2: i, via: i, color: ln.color, dashed: s.dashed })
    }
    if (ln.start >= 0 && ln.col === i) {
      ln.end = n
      ln.open = true
    }
  })

  return { nodes, edges, lines: lines.filter((l) => l.start >= 0), columns }
}

export interface FoldedLayout extends GraphLayout {
  /** How many columns share the last one; 0 when the graph fits. */
  folded: number
}

/**
 * Fits a layout into `max` columns. When it needs more, every column from
 * the last on is drawn as that one: their lanes run together there, so the
 * edges and bands down it are marked folded, while their commits keep the
 * colour of their branch. Edges still curve out to the lanes they join, so
 * where those branches start and end stays visible.
 */
export function foldLayout(layout: GraphLayout, max: number): FoldedLayout {
  if (layout.columns <= max) return { ...layout, folded: 0 }
  const last = max - 1
  const fold = (col: number) => Math.min(col, last)

  const nodes = layout.nodes.map((n) => (n.col < last ? n : { ...n, col: last, folded: true }))
  const edges = layout.edges.map((e) =>
    Math.max(e.c1, e.c2, e.via) < last
      ? e
      : { ...e, c1: fold(e.c1), c2: fold(e.c2), via: fold(e.via), folded: e.via >= last },
  )
  // The lines in the shared column become one band per stretch of rows
  // they cover between them.
  const lines = layout.lines.filter((l) => l.col < last)
  let band: GraphLine | undefined
  for (const l of layout.lines.filter((l) => l.col >= last).sort((a, b) => a.start - b.start)) {
    if (band && l.start <= band.end + 1) {
      band.end = Math.max(band.end, l.end)
      band.open ||= l.open
    } else {
      band = { ...l, col: last, folded: true }
      lines.push(band)
    }
  }
  return { nodes, edges, lines, columns: max, folded: layout.columns - last }
}

/** Geometry shared by the graph and the table rows it overlays. */
export const ROW_HEIGHT = 36
export const COL_WIDTH = 20
const CURVE = 20

export const colX = (col: number) => COL_WIDTH + col * COL_WIDTH
export const rowY = (row: number) => ROW_HEIGHT / 2 + row * ROW_HEIGHT

/** Width the graph needs for a given number of columns. */
export const graphWidth = (columns: number) => COL_WIDTH * (columns + 1)

/**
 * SVG path for an edge. An edge leaves its child, moves into its travel
 * column over one row if it has to, runs straight down, and curves into the
 * parent's column over the last row.
 */
export function edgePath(e: GraphEdge): string {
  const x1 = colX(e.c1)
  const y1 = rowY(e.r1)
  const x2 = colX(e.c2)
  const y2 = rowY(e.r2)
  const xv = colX(e.via)

  if (e.r2 - e.r1 <= 1) {
    if (x1 === x2) return `M${x1} ${y1} V${y2}`
    return `M${x1} ${y1} C${x1} ${y1 + CURVE} ${x2} ${y2 - CURVE} ${x2} ${y2}`
  }
  let d = `M${x1} ${y1}`
  if (xv !== x1) {
    const y = y1 + ROW_HEIGHT
    d += ` C${x1} ${y1 + CURVE} ${xv} ${y - CURVE} ${xv} ${y}`
  }
  if (xv !== x2) {
    const y = y2 - ROW_HEIGHT
    d += ` V${y} C${xv} ${y + CURVE} ${x2} ${y2 - CURVE} ${x2} ${y2}`
  } else {
    d += ` V${y2}`
  }
  return d
}
