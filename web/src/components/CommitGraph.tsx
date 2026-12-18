import { memo } from 'react'
import { colX, edgePath, ROW_HEIGHT, rowY, type GraphLayout } from '../lib/graph'

/** How far a branch's band reaches past its first and last commit. */
const BAND_PAD = 14
/** Colour of the lanes that share the last column of a folded graph. */
const FOLDED = 'var(--muted)'

export type NodeKind = 'commit' | 'merge' | 'head' | 'wip'

interface Props {
  layout: GraphLayout
  kinds: NodeKind[]
  /** Visible row window; only this slice is drawn. */
  first: number
  last: number
  width: number
  top: number
}

/**
 * The commit graph, drawn as one SVG laid over the first column of the
 * history table. Each branch line gets a translucent band — its territory —
 * with the edges and commit nodes on top. In a folded graph the lanes that
 * share the last column are grey, and their commits small.
 */
export const CommitGraph = memo(function CommitGraph({ layout, kinds, first, last, width, top }: Props) {
  const rows = layout.nodes.length
  const height = rows * ROW_HEIGHT
  const from = Math.max(0, first - 1)
  const to = Math.min(rows - 1, last + 1)

  return (
    <svg
      aria-hidden="true"
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      fill="none"
      strokeWidth={2}
      strokeLinecap="round"
      className="pointer-events-none absolute left-0 z-[1] overflow-hidden"
      style={{ top }}
    >
      {layout.lines.map((l, i) => {
        if (l.end < from || l.start > to) return null
        const y = rowY(l.start) - BAND_PAD
        const bottom = l.open ? height + 10 : rowY(l.end) + BAND_PAD
        return (
          <rect
            key={`t${i}`}
            x={colX(l.col) - 9}
            y={y}
            width={18}
            height={bottom - y}
            rx={9}
            fill={l.folded ? FOLDED : l.color}
            opacity={0.1}
            stroke="none"
          />
        )
      })}

      {layout.edges.map((e, i) => {
        if (e.r2 < from || e.r1 > to) return null
        return (
          <path
            key={`e${i}`}
            d={edgePath(e)}
            stroke={e.folded ? FOLDED : e.color}
            strokeOpacity={e.folded ? 0.6 : undefined}
            strokeDasharray={e.dashed ? '2 4' : undefined}
          />
        )
      })}

      {layout.nodes.slice(from, to + 1).map((n) => {
        const cx = colX(n.col)
        const cy = rowY(n.row)
        const kind = kinds[n.row]
        // HEAD and the uncommitted changes keep their markers in the shared column.
        if (n.folded && (kind === 'commit' || kind === 'merge')) {
          return <circle key={n.row} cx={cx} cy={cy} r={4} fill={n.color} stroke="var(--panel)" />
        }
        switch (kind) {
          case 'wip':
            return (
              <circle
                key={n.row}
                cx={cx}
                cy={cy}
                r={5}
                fill="var(--panel)"
                stroke={n.color}
                strokeWidth={1.5}
                strokeDasharray="2 2"
              />
            )
          case 'head':
            return (
              <g key={n.row}>
                <circle cx={cx} cy={cy} r={11} fill={n.color} opacity={0.2} stroke="none" />
                <circle cx={cx} cy={cy} r={6.5} fill={n.color} stroke="var(--panel)" />
              </g>
            )
          case 'merge':
            return (
              <g key={n.row}>
                <circle cx={cx} cy={cy} r={5.5} fill="var(--panel)" stroke={n.color} strokeWidth={2.5} />
                <circle cx={cx} cy={cy} r={2} fill={n.color} stroke="none" />
              </g>
            )
          default:
            return <circle key={n.row} cx={cx} cy={cy} r={5.5} fill={n.color} stroke="var(--panel)" />
        }
      })}
    </svg>
  )
})
