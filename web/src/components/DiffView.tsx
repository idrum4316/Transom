import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Fragment, memo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { api } from '../api/client'
import type { DiffHunk, DiffLine, DiffTarget, FileDiff } from '../api/types'
import { hiddenLines, hunkHeader, splitRows } from '../lib/diffrows'
import { plural, splitPath } from '../lib/format'
import { keys, useRepo, useRepoLinks } from '../repo'
import { setPrefs, usePrefs } from '../state/prefs'
import { Icon } from './Icon'

const LINE_HEIGHT = 21

function Text({ line }: { line: DiffLine }) {
  return (
    <>
      {line.text}
      {line.noEol && <span className="text-muted select-none"> ⏎ no newline at end of file</span>}
    </>
  )
}

/** Row telling how many unchanged lines are hidden; clicking shows the whole file. */
function Gap({ lines, columns, onExpand }: { lines: number; columns: number; onExpand?: () => void }) {
  if (lines <= 0) return null
  return (
    <div className={`g ${columns === 4 ? 'split' : 'unified'}`}>
      <div className="ln hunk" />
      {columns === 3 && <div className="ln hunk" />}
      <button
        className="hunk"
        style={{ gridColumn: columns === 4 ? 'span 3' : undefined }}
        onClick={onExpand}
        title="Show the whole file"
      >
        ⋯  {plural(lines, 'unchanged line')}
      </button>
    </div>
  )
}

const SplitHunk = memo(function SplitHunk({ hunk }: { hunk: DiffHunk }) {
  const rows = splitRows(hunk.lines)
  return (
    <div
      className="g split"
      style={{ contentVisibility: 'auto', containIntrinsicSize: `auto ${(rows.length + 1) * LINE_HEIGHT}px` }}
    >
      <div className="ln hunk" />
      <div className="cd hunk" style={{ gridColumn: 'span 3' }}>
        {hunkHeader(hunk)}
      </div>
      {rows.map(({ left, right }, i) => {
        const l = !left ? 'void' : left.kind === 'del' ? 'del' : ''
        const r = !right ? 'void' : right.kind === 'add' ? 'add' : ''
        return (
          <Fragment key={i}>
            <div className={`ln ${l === 'del' ? 'del-n' : l}`}>{left?.old}</div>
            <div className={`cd ${l === 'del' ? 'del-c' : l}`}>{left && <Text line={left} />}</div>
            <div className={`ln divide ${r === 'add' ? 'add-n' : r}`}>{right?.new}</div>
            <div className={`cd ${r === 'add' ? 'add-c' : r}`}>{right && <Text line={right} />}</div>
          </Fragment>
        )
      })}
    </div>
  )
})

const UnifiedHunk = memo(function UnifiedHunk({ hunk }: { hunk: DiffHunk }) {
  return (
    <div
      className="g unified"
      style={{ contentVisibility: 'auto', containIntrinsicSize: `auto ${(hunk.lines.length + 1) * LINE_HEIGHT}px` }}
    >
      <div className="ln hunk" />
      <div className="ln hunk" />
      <div className="cd hunk">{hunkHeader(hunk)}</div>
      {hunk.lines.map((line, i) => {
        const k = line.kind === 'ctx' ? '' : line.kind
        return (
          <Fragment key={i}>
            <div className={`ln ${k && k + '-n'}`}>{line.old}</div>
            <div className={`ln ${k && k + '-n'}`}>{line.new}</div>
            <div className={`cd ${k && k + '-c'}`}>
              <Text line={line} />
            </div>
          </Fragment>
        )
      })}
    </div>
  )
})

function Notice({ children }: { children: ReactNode }) {
  return <p className="m-0 px-4 py-6 text-[13px] text-muted">{children}</p>
}

/** The hunks of one file, side by side or unified. */
export function DiffBody({
  diff,
  layout,
  onExpand,
}: {
  diff: FileDiff
  layout: 'split' | 'unified'
  onExpand?: () => void
}) {
  if (diff.binary) return <Notice>Binary file — no text diff to show.</Notice>
  if (diff.hunks.length === 0) {
    if (diff.status === 'renamed') return <Notice>Renamed without changes to its contents.</Notice>
    if (diff.status === 'added') return <Notice>An empty file was added.</Notice>
    if (diff.status === 'deleted') return <Notice>An empty file was deleted.</Notice>
    return <Notice>No changes to show. The file's mode may have changed, or only whitespace differs.</Notice>
  }
  const gaps = hiddenLines(diff)
  const columns = layout === 'split' ? 4 : 3
  const Hunk = layout === 'split' ? SplitHunk : UnifiedHunk
  return (
    <div className="min-w-[720px]">
      {diff.hunks.map((hunk, i) => (
        <Fragment key={i}>
          <Gap lines={gaps[i]} columns={columns} onExpand={onExpand} />
          <Hunk hunk={hunk} />
        </Fragment>
      ))}
      <Gap lines={gaps[diff.hunks.length]} columns={columns} onExpand={onExpand} />
      {diff.truncated && (
        <Notice>This diff is too large to show in full. Use git on the command line to see the rest.</Notice>
      )}
    </div>
  )
}

interface PaneProps {
  target: DiffTarget
  /** Line under the file name, e.g. the commit it belongs to. */
  subtitle: ReactNode
  before: ReactNode
  after: ReactNode
  onPrev?: () => void
  onNext?: () => void
  /** Poll for changes; used for working copy files, which change under us. */
  live?: boolean
  /** Extra controls placed before the layout switch. */
  extra?: ReactNode
}

/** A file's diff with its toolbar: layout, whitespace and file navigation. */
export function DiffPane({ target, subtitle, before, after, onPrev, onNext, live, extra }: PaneProps) {
  const { repoId } = useRepo()
  const links = useRepoLinks()
  const prefs = usePrefs()
  // Whole-file view is a per-file choice, so remember which file asked for it.
  const id = JSON.stringify(target)
  const [fullFor, setFullFor] = useState<string | null>(null)
  const full = fullFor === id

  const opts = { ignoreWhitespace: prefs.hideWhitespace, full }
  const query = useQuery({
    queryKey: keys.diff(repoId, target, opts),
    queryFn: ({ signal }) => api.diff(repoId, target, opts, signal),
    placeholderData: keepPreviousData,
    refetchInterval: live ? 4000 : false,
    staleTime: live ? 0 : Infinity,
  })
  const diff = query.data
  const [dir, name] = splitPath(target.path)

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-panel">
      <div className="flex min-h-[52px] flex-wrap items-center gap-3 border-b border-line px-4 py-2">
        <Link className="tb" to={links.history()}>
          <Icon name="arrow-left" />
          History
        </Link>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1 className="mono m-0 truncate text-sm font-medium" title={target.path}>
            <span className="text-muted">{dir}</span>
            {name}
          </h1>
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">{subtitle}</span>
        </div>
        {diff && !diff.binary && (
          <span className="mono inline-flex gap-1.5 text-xs">
            <span className="text-add">+{diff.additions}</span>
            <span className="text-del">−{diff.deletions}</span>
          </span>
        )}
        <div className="flex-[1_1_10px]" />
        {extra}
        <div role="group" aria-label="Diff layout" className="inline-flex rounded-[9px] bg-chip p-[3px]">
          <button
            className="seg"
            aria-pressed={prefs.diffLayout === 'split'}
            onClick={() => setPrefs({ diffLayout: 'split' })}
          >
            Split
          </button>
          <button
            className="seg"
            aria-pressed={prefs.diffLayout === 'unified'}
            onClick={() => setPrefs({ diffLayout: 'unified' })}
          >
            Unified
          </button>
        </div>
        <button
          className="tb"
          aria-pressed={prefs.hideWhitespace}
          style={prefs.hideWhitespace ? { borderColor: 'var(--muted)', background: 'var(--chip)' } : undefined}
          onClick={() => setPrefs({ hideWhitespace: !prefs.hideWhitespace })}
        >
          <Icon name="lines" />
          Hide whitespace
        </button>
        <div className="inline-flex gap-1.5">
          <button className="tb px-2.5" aria-label="Previous file" disabled={!onPrev} onClick={onPrev}>
            <Icon name="chevron-left" />
          </button>
          <button className="tb px-2.5" aria-label="Next file" disabled={!onNext} onClick={onNext}>
            <Icon name="chevron-right" />
          </button>
        </div>
      </div>

      {prefs.diffLayout === 'split' && (
        <div className="grid grid-cols-2 border-b border-line text-[11px] font-semibold tracking-[0.06em] text-muted uppercase">
          <div className="flex gap-2 px-4 py-2">{before}</div>
          <div className="flex gap-2 px-4 py-2 shadow-[inset_1px_0_0_var(--line)]">{after}</div>
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-auto" style={{ opacity: query.isPlaceholderData ? 0.6 : 1 }}>
        {diff ? (
          <DiffBody diff={diff} layout={prefs.diffLayout} onExpand={full ? undefined : () => setFullFor(id)} />
        ) : query.isError ? (
          <Notice>Could not load this diff: {query.error.message}</Notice>
        ) : (
          <Notice>Loading diff…</Notice>
        )}
      </div>
    </main>
  )
}

/** Label for the Before/After header: a caption and what it refers to. */
export function Side({ label, value }: { label: string; value: string }) {
  return (
    <>
      <span>{label}</span>
      <span className="mono font-normal tracking-normal normal-case">{value}</span>
    </>
  )
}
