import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { Link } from 'react-router'
import type { DiffTarget } from '../api/client'
import type { DiffHunk, DiffLine, FileDiff, SubmoduleDiff } from '../api/types'
import type { DiffHighlights, DiffSide } from '../highlight/diff'
import { TOKEN_KINDS } from '../highlight/tokens'
import { hiddenLines, hunkHeader, splitRows, type SplitRow } from '../lib/diffrows'
import { plural, relativeDate, shortHash, splitPath } from '../lib/format'
import { diffKeys, hunkTarget, keyRange, lineKey, lineNumbers, pickedIn, type LineKey } from '../lib/lineselect'
import { SCROLL_ROOT, useNearViewport } from '../lib/nearViewport'
import { useDiff, useDiffHighlights } from '../queries'
import { useRepoLinks } from '../repo'
import { setPrefs, usePrefs } from '../state/prefs'
import { Icon } from './Icon'

const LINE_HEIGHT = 21

const cls = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ')

/**
 * What the hunks of a working-copy diff offer: buttons in each header that
 * stage (or unstage) the hunk, or discard it, and line numbers that pick out
 * single lines for them to take instead.
 */
interface HunkStaging {
  verb: 'Stage' | 'Unstage'
  /** Why parts of this diff cannot be staged; the controls are off while it is set. */
  blocked?: string
  /** Something is already being staged; the buttons wait for it. */
  busy: boolean
  /** A press on a changed line's number: toggles the line, or with shift selects up to it. */
  onPress: (key: LineKey, shift: boolean) => void
  /** The pointer moved onto a changed line's number while pressed. */
  onDrag: (key: LineKey) => void
  onHunk: (hunk: DiffHunk) => void
  /** Discards the hunk, or the selection; unstaged diffs only. */
  onDiscard?: (hunk: DiffHunk) => void
}

interface HunkProps {
  hunk: DiffHunk
  /** The hunk's selected lines, as pickedIn gives them. */
  picked: string
  /** How many lines are selected in all, when some of them are in this hunk; else 0. */
  count: number
  staging?: HunkStaging
  highlights?: DiffHighlights
  /** It is the first hunk of the diff. */
  first: boolean
}

/** What makes a changed line's number pick the line out, when lines can be picked. */
function gutter(key: LineKey | undefined, staging: HunkStaging | undefined) {
  if (!key || !staging || staging.blocked) return undefined
  return {
    title: 'Click to select this line, shift-click or drag to select more',
    onMouseDown: (e: MouseEvent) => {
      if (e.button !== 0) return
      // Keep a drag from selecting text.
      e.preventDefault()
      staging.onPress(key, e.shiftKey)
    },
    onMouseEnter: (e: MouseEvent) => {
      if (e.buttons & 1) staging.onDrag(key)
    },
  }
}

function HunkHead({ hunk, count, staging, span }: Pick<HunkProps, 'hunk' | 'count' | 'staging'> & { span?: number }) {
  if (!staging) {
    return (
      <div className="cd hunk hunk-head" style={{ gridColumn: span ? `span ${span}` : undefined }}>
        <span className="min-w-0 flex-1">{hunkHeader(hunk)}</span>
      </div>
    )
  }
  const { verb, blocked, onDiscard } = staging
  const off = !!blocked || staging.busy
  const what = count > 0 ? plural(count, 'line') : 'hunk'
  const tip = (verb: string) =>
    blocked
      ? undefined
      : count > 0
        ? `${verb} the selected lines. Esc clears the selection.`
        : `${verb} this hunk, or select lines by their numbers to ${verb.toLowerCase()} just those`
  return (
    <div className="cd hunk hunk-head" style={{ gridColumn: span ? `span ${span}` : undefined }}>
      <span className="min-w-0 flex-1">{hunkHeader(hunk)}</span>
      <span className="flex flex-none gap-1.5" title={blocked}>
        {onDiscard && (
          <button className="hb hb-discard" disabled={off} title={tip('Discard')} onClick={() => onDiscard(hunk)}>
            Discard {what}
          </button>
        )}
        <button className="hb" disabled={off} title={tip(verb)} onClick={() => staging.onHunk(hunk)}>
          {verb} {what}
        </button>
      </span>
    </div>
  )
}

/** A line's text, with its tokens in colour once highlights has them. */
function colored(text: string, tokens: Uint16Array | undefined): ReactNode {
  if (!tokens || tokens.length === 0) return text
  const parts: ReactNode[] = []
  let start = 0
  for (let i = 0; i < tokens.length; i += 2) {
    const part = text.slice(start, tokens[i])
    const kind = tokens[i + 1]
    parts.push(
      kind === 0 ? (
        part
      ) : (
        <span key={i} className={'syn-' + TOKEN_KINDS[kind]}>
          {part}
        </span>
      ),
    )
    start = tokens[i]
  }
  if (start < text.length) parts.push(text.slice(start))
  return parts
}

interface TextProps {
  line: DiffLine
  /** The version of the file to take the line's colours from. */
  side: DiffSide
  highlights?: DiffHighlights
}

const Text = memo(function Text({ line, side, highlights }: TextProps) {
  return (
    <>
      {colored(line.text, highlights?.get(line, side))}
      {line.noEol && <span className="text-muted select-none"> ⏎ no newline at end of file</span>}
    </>
  )
})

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

/** Rows per block. Blocks off screen are skipped by the browser, and get their colours when scrolled near. */
const BLOCK_ROWS = 100

const blocksOf = <T,>(rows: T[]): T[][] =>
  Array.from({ length: Math.ceil(rows.length / BLOCK_ROWS) }, (_, i) =>
    rows.slice(i * BLOCK_ROWS, (i + 1) * BLOCK_ROWS),
  )

interface BlockProps<T> {
  rows: T[]
  /** The selected lines among the rows, as pickedIn gives them. */
  picked: string
  staging?: HunkStaging
  highlights?: DiffHighlights
  /** Highlight at once, as the block is likely on screen from the start. */
  first: boolean
}

const blockStyle = (rows: number): CSSProperties => ({
  contentVisibility: 'auto',
  containIntrinsicSize: `auto ${rows * LINE_HEIGHT}px`,
})

const SplitBlock = memo(function SplitBlock({ rows, picked, staging, highlights, first }: BlockProps<SplitRow>) {
  const { ref, near } = useNearViewport<HTMLDivElement>(first)
  const hl = near ? highlights : undefined
  const selected = new Set(picked.split(' '))
  return (
    <div ref={ref} className="g split" style={blockStyle(rows.length)}>
      {rows.map(({ left, right }, i) => {
        const l = !left ? 'void' : left.kind === 'del' ? 'del' : ''
        const r = !right ? 'void' : right.kind === 'add' ? 'add' : ''
        // Context sits on both sides and has no key; a change has one on its own side.
        const lk = left && lineKey(left)
        const rk = right && lineKey(right)
        const lOn = !!lk && selected.has(lk)
        const rOn = !!rk && selected.has(rk)
        const lg = gutter(lk, staging)
        const rg = gutter(rk, staging)
        return (
          <Fragment key={i}>
            <div className={cls('ln', l === 'del' ? 'del-n' : l, lg && 'pick', lOn && 'sel')} {...lg}>
              {left?.old}
            </div>
            <div className={cls('cd', l === 'del' ? 'del-c' : l, lOn && 'sel')}>
              {left && <Text line={left} side="old" highlights={hl} />}
            </div>
            <div className={cls('ln divide', r === 'add' ? 'add-n' : r, rg && 'pick', rOn && 'sel')} {...rg}>
              {right?.new}
            </div>
            <div className={cls('cd', r === 'add' ? 'add-c' : r, rOn && 'sel')}>
              {right && <Text line={right} side="new" highlights={hl} />}
            </div>
          </Fragment>
        )
      })}
    </div>
  )
})

const SplitHunk = memo(function SplitHunk({ hunk, picked, count, staging, highlights, first }: HunkProps) {
  const blocks = useMemo(
    () =>
      blocksOf(splitRows(hunk.lines)).map((rows) => ({
        rows,
        lines: rows.flatMap(({ left, right }) => [left, right].filter((l) => l !== undefined)),
      })),
    [hunk.lines],
  )
  const selected = new Set(picked && picked.split(' '))
  return (
    <>
      <div className="g split">
        <div className="ln hunk" />
        <HunkHead hunk={hunk} count={count} staging={staging} span={3} />
      </div>
      {blocks.map(({ rows, lines }, i) => (
        <SplitBlock
          key={i}
          rows={rows}
          picked={pickedIn({ lines }, selected)}
          staging={staging}
          highlights={highlights}
          first={first && i === 0}
        />
      ))}
    </>
  )
})

const UnifiedBlock = memo(function UnifiedBlock({ rows, picked, staging, highlights, first }: BlockProps<DiffLine>) {
  const { ref, near } = useNearViewport<HTMLDivElement>(first)
  const hl = near ? highlights : undefined
  const selected = new Set(picked.split(' '))
  return (
    <div ref={ref} className="g unified" style={blockStyle(rows.length)}>
      {rows.map((line, i) => {
        const k = line.kind === 'ctx' ? '' : line.kind
        const key = lineKey(line)
        const on = !!key && selected.has(key)
        const g = gutter(key, staging)
        const number = cls('ln', k && k + '-n', g && 'pick', on && 'sel')
        return (
          <Fragment key={i}>
            <div className={number} {...g}>
              {line.old}
            </div>
            <div className={number} {...g}>
              {line.new}
            </div>
            <div className={cls('cd', k && k + '-c', on && 'sel')}>
              <Text line={line} side={line.kind === 'del' ? 'old' : 'new'} highlights={hl} />
            </div>
          </Fragment>
        )
      })}
    </div>
  )
})

const UnifiedHunk = memo(function UnifiedHunk({ hunk, picked, count, staging, highlights, first }: HunkProps) {
  const blocks = useMemo(() => blocksOf(hunk.lines), [hunk.lines])
  const selected = new Set(picked && picked.split(' '))
  return (
    <>
      <div className="g unified">
        <div className="ln hunk" />
        <div className="ln hunk" />
        <HunkHead hunk={hunk} count={count} staging={staging} />
      </div>
      {blocks.map((rows, i) => (
        <UnifiedBlock
          key={i}
          rows={rows}
          picked={pickedIn({ lines: rows }, selected)}
          staging={staging}
          highlights={highlights}
          first={first && i === 0}
        />
      ))}
    </>
  )
})

function Notice({ children }: { children: ReactNode }) {
  return <p className="m-0 px-4 py-6 text-body text-muted">{children}</p>
}

/** A path or commit within a sentence; monospace sits a step below the text around it. */
const Mono = ({ children }: { children: ReactNode }) => <span className="mono text-small text-text">{children}</span>

/**
 * What a submodule's diff shows in place of lines: the commit recorded on
 * each side, and the commits between them. workTree says it is the diff of
 * the work tree, which can also find changes to the submodule's own files.
 */
function SubmoduleBody({ path, sub, workTree }: { path: string; sub: SubmoduleDiff; workTree?: boolean }) {
  const name = <Mono>{path}</Mono>
  const from = sub.old && <Mono>{shortHash(sub.old)}</Mono>
  const to = sub.new && <Mono>{shortHash(sub.new)}</Mono>
  const moved = !!sub.old && !!sub.new && sub.old !== sub.new
  const listed = sub.commits.length
  const between = [
    sub.added > 0 && `${plural(sub.added, 'commit')} added`,
    sub.removed > 0 && `${plural(sub.removed, 'commit')} removed`,
  ].filter(Boolean)
  const own = [sub.modified && 'modified content', sub.untracked && 'untracked content'].filter(Boolean)

  return (
    <div className="flex max-w-[760px] flex-col gap-4 px-4 py-5 text-body">
      <div className="flex items-start gap-3">
        <Icon name="folder" size={18} className="mt-px text-muted" />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="m-0 font-semibold">
            {!sub.old ? (
              <>Submodule added at {to}</>
            ) : !sub.new ? (
              <>Submodule removed; it was at {from}</>
            ) : moved ? (
              <>
                Submodule moved from {from} to {to}
              </>
            ) : (
              <>Submodule still at {from}, the commit recorded for it</>
            )}
          </p>
          {moved && between.length > 0 && <p className="m-0 text-small text-muted">{between.join(', ')}</p>}
        </div>
      </div>

      {listed > 0 && (
        <ol className="m-0 flex list-none flex-col border-t border-line p-0" aria-label="Commits between">
          {sub.commits.map((c) => (
            <li key={c.hash} className="flex min-h-8 items-center gap-2.5 border-b border-line">
              <span
                className={`w-3 flex-none text-center ${c.removed ? 'text-del' : 'text-add'}`}
                title={c.removed ? 'Removed' : 'Added'}
              >
                {c.removed ? '−' : '+'}
              </span>
              <span className="mono flex-none text-small text-muted">{shortHash(c.hash)}</span>
              <span className={`min-w-0 flex-1 truncate${c.removed ? ' text-muted' : ''}`} title={c.subject}>
                {c.subject}
              </span>
              <span className="flex-none text-small text-muted">
                {c.author} · {relativeDate(c.date)}
              </span>
            </li>
          ))}
        </ol>
      )}
      {sub.added + sub.removed > listed && listed > 0 && (
        <p className="m-0 text-small text-muted">
          And {plural(sub.added + sub.removed - listed, 'earlier commit')}.
        </p>
      )}
      {moved && sub.missing && (
        <p className="m-0 text-muted">
          The commits in between can’t be listed: {name} isn’t checked out here, or doesn’t have them yet.
        </p>
      )}
      {workTree && moved && (
        <p className="m-0 text-muted">
          Staging records {to} as the commit for {name}. Discarding checks out {from} in it again.
        </p>
      )}
      {own.length > 0 && (
        <p className="m-0 text-muted">
          {name} {moved ? 'also has' : 'has'} {own.join(' and ')}. Those changes belong to the submodule: open it from
          the repository menu to review and commit them there.
        </p>
      )}
    </div>
  )
}

/** What an untracked directory holding a repository of its own shows instead of a diff. */
function NestedBody({ path }: { path: string }) {
  return (
    <div className="flex max-w-[760px] flex-col gap-3 px-4 py-5 text-body">
      <div className="flex items-start gap-3">
        <Icon name="folder" size={18} className="mt-px text-muted" />
        <p className="m-0 font-semibold">A separate repository inside this one</p>
      </div>
      <p className="m-0 text-muted">
        <Mono>{path}</Mono> has a git repository of its own, so it has no diff here. Transom leaves it out of
        staging: recorded as it is, it would be a submodule with nowhere to fetch it from, and clones would get an
        empty folder.
      </p>
      <p className="m-0 text-muted">
        To track it, add it with <Mono>git submodule add</Mono>. To stop seeing it here, list it in{' '}
        <Mono>.gitignore</Mono>.
      </p>
    </div>
  )
}

const NONE: ReadonlySet<LineKey> = new Set()

/** The hunks of one file, side by side or unified. */
export function DiffBody({
  diff,
  layout,
  onExpand,
  staging,
  selected = NONE,
  workTree,
  highlights,
}: {
  diff: FileDiff
  layout: 'split' | 'unified'
  onExpand?: () => void
  staging?: HunkStaging
  selected?: ReadonlySet<LineKey>
  /** The diff is of the work tree against the index. */
  workTree?: boolean
  highlights?: DiffHighlights
}) {
  if (diff.nested) return <NestedBody path={diff.path} />
  if (diff.submodule) return <SubmoduleBody path={diff.path} sub={diff.submodule} workTree={workTree} />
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
      {diff.hunks.map((hunk, i) => {
        const picked = pickedIn(hunk, selected)
        return (
          <Fragment key={i}>
            <Gap lines={gaps[i]} columns={columns} onExpand={onExpand} />
            <Hunk
              hunk={hunk}
              picked={picked}
              count={picked ? selected.size : 0}
              staging={staging}
              highlights={highlights}
              first={i === 0}
            />
          </Fragment>
        )
      })}
      <Gap lines={gaps[diff.hunks.length]} columns={columns} onExpand={onExpand} />
      {diff.truncated && (
        <Notice>This diff is too large to show in full. Use git on the command line to see the rest.</Notice>
      )}
    </div>
  )
}

/** Staging, unstaging or discarding parts of a working-copy file, for DiffPane to offer. */
export interface PaneStaging {
  verb: 'Stage' | 'Unstage'
  /** Something else is changing the file's diff, such as staging the whole file. */
  busy: boolean
  /** Stages (or unstages) these changed lines of diff; resolves to whether that worked. */
  apply: (diff: FileDiff, lines: LineNumbers) => Promise<boolean>
  /**
   * Discards these changed lines of diff once the user confirms, and runs
   * after when they are gone. hunk says they are one whole hunk. Set for
   * unstaged diffs only.
   */
  discard?: (diff: FileDiff, lines: LineNumbers, opts: { hunk: boolean; after: () => Promise<unknown> }) => void
}

type LineNumbers = ReturnType<typeof lineNumbers>

const NO_SELECTION = { id: '', keys: NONE }

/**
 * The selected lines of a diff and the hunks' staging controls. A selection
 * belongs to one version of one file's diff: once staging changes the diff,
 * or another file is shown, it is gone.
 */
function useHunkStaging(
  pane: PaneStaging | undefined,
  query: ReturnType<typeof useDiff>,
  target: string,
  hideWhitespace: boolean,
) {
  const diff = query.data
  const id = `${target} ${diff?.version ?? ''}`
  const [selection, setSelection] = useState<{ id: string; keys: ReadonlySet<LineKey> }>(NO_SELECTION)
  const selected = selection.id === id ? selection.keys : NONE
  const keys = useMemo(() => (diff ? diffKeys(diff) : []), [diff])
  const [working, setWorking] = useState(false)

  // The handlers read the latest of these, so they stay the same functions
  // and a hunk renders again only when its own lines change.
  const latest = useRef({ id, keys, selected, diff, pane, refetch: query.refetch })
  useLayoutEffect(() => {
    latest.current = { id, keys, selected, diff, pane, refetch: query.refetch }
  })
  // Where a shift-click or drag selects from, and what a drag started with.
  const anchor = useRef<{ id: string; key: LineKey } | null>(null)
  const drag = useRef<{ base: ReadonlySet<LineKey>; on: boolean } | null>(null)
  useEffect(() => {
    const end = () => {
      drag.current = null
    }
    window.addEventListener('mouseup', end)
    return () => window.removeEventListener('mouseup', end)
  }, [])

  const extend = useCallback((key: LineKey) => {
    const { id, keys } = latest.current
    const from = anchor.current
    const d = drag.current
    if (!from || !d || from.id !== id) return
    const next = new Set(d.base)
    for (const k of keyRange(keys, from.key, key)) {
      if (d.on) next.add(k)
      else next.delete(k)
    }
    setSelection({ id, keys: next })
  }, [])

  const press = useCallback(
    (key: LineKey, shift: boolean) => {
      const { id, selected } = latest.current
      if (!shift || anchor.current?.id !== id) anchor.current = { id, key }
      // A plain press toggles the line, and a drag from it does the same to the lines it covers.
      drag.current = { base: selected, on: shift || !selected.has(key) }
      extend(key)
    },
    [extend],
  )

  const stageHunk = useCallback(async (hunk: DiffHunk) => {
    const { diff, pane, selected, refetch } = latest.current
    if (!diff || !pane) return
    setWorking(true)
    try {
      await pane.apply(diff, lineNumbers(hunkTarget(hunk, selected)))
      // Wait for the diff this changed, so the next press picks lines from it.
      await refetch({ cancelRefetch: false })
    } finally {
      setWorking(false)
    }
  }, [])

  // The confirmation dialog shows its own progress, and keeps the page out
  // of reach until the diff has been loaded again.
  const discardHunk = useCallback((hunk: DiffHunk) => {
    const { diff, pane, selected, refetch } = latest.current
    if (!diff || !pane?.discard) return
    pane.discard(diff, lineNumbers(hunkTarget(hunk, selected)), {
      hunk: !pickedIn(hunk, selected),
      after: () => refetch({ cancelRefetch: false }),
    })
  }, [])

  const hasSelection = selected.size > 0
  useEffect(() => {
    if (!hasSelection) return
    const onKey = (e: KeyboardEvent) => {
      // A dialog or menu closing on Escape has already handled it.
      if (e.key === 'Escape' && !e.defaultPrevented) setSelection(NO_SELECTION)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [hasSelection])

  const verb = pane?.verb
  const versioned = !!diff?.version
  const canDiscard = !!pane?.discard
  const doing = canDiscard ? `${verb?.toLowerCase()} or discard` : verb?.toLowerCase()
  const blocked = hideWhitespace
    ? `Show whitespace changes to ${doing} hunks or lines`
    : diff?.truncated
      ? `This diff is too large to ${doing} in parts`
      : undefined
  const busy = !!pane?.busy || working || query.isPlaceholderData
  const staging = useMemo<HunkStaging | undefined>(
    () =>
      verb && versioned
        ? {
            verb,
            blocked,
            busy,
            onPress: press,
            onDrag: extend,
            onHunk: (h) => void stageHunk(h),
            onDiscard: canDiscard ? discardHunk : undefined,
          }
        : undefined,
    [verb, versioned, blocked, busy, press, extend, stageHunk, canDiscard, discardHunk],
  )
  return { staging, selected }
}

interface PaneProps {
  target: DiffTarget
  /** Line under the file name, e.g. the commit it belongs to. */
  subtitle: ReactNode
  before: ReactNode
  after: ReactNode
  onPrev?: () => void
  onNext?: () => void
  /** Keep the diff current; used for working copy files, which change under us. */
  live?: boolean
  /** Extra controls placed before the layout switch. */
  extra?: ReactNode
  /** Where the History button goes; the history as it opens by default. */
  back?: string
  /** Offers staging (or unstaging) single hunks and lines of a working-copy file. */
  staging?: PaneStaging
}

/** A file's diff with its toolbar: layout, whitespace and file navigation. */
export function DiffPane({ target, subtitle, before, after, onPrev, onNext, live, extra, back, staging }: PaneProps) {
  const links = useRepoLinks()
  const prefs = usePrefs()
  // Whole-file view is a per-file choice, so remember which file asked for it.
  const id = JSON.stringify(target)
  const [fullFor, setFullFor] = useState<string | null>(null)
  const full = fullFor === id

  const opts = { ignoreWhitespace: prefs.hideWhitespace, full }
  const query = useDiff(target, opts, !!live)
  const diff = query.data
  const highlights = useDiffHighlights(query, target, opts)
  const parts = useHunkStaging(staging, query, id, prefs.hideWhitespace)
  const [dir, name] = splitPath(target.path)

  return (
    <main className="flex min-h-0 min-w-0 flex-1 flex-col bg-panel">
      <div className="flex min-h-[52px] flex-wrap items-center gap-3 border-b border-line px-4 py-2">
        <Link className="tb" to={back ?? links.history()}>
          <Icon name="arrow-left" />
          History
        </Link>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h1 className="mono m-0 truncate text-body font-medium" title={target.path}>
            <span className="text-muted">{dir}</span>
            {name}
          </h1>
          <span className="flex min-w-0 items-center gap-1.5 text-small text-muted">{subtitle}</span>
        </div>
        {diff && !diff.binary && !diff.submodule && !diff.nested && (
          <span className="mono inline-flex gap-1.5 text-small">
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
        <div className="grid grid-cols-2 border-b border-line text-label font-semibold tracking-[0.06em] text-muted uppercase">
          <div className="flex gap-2 px-4 py-2">{before}</div>
          <div className="flex gap-2 px-4 py-2 shadow-[inset_1px_0_0_var(--line)]">{after}</div>
        </div>
      )}

      <div
        {...SCROLL_ROOT}
        className="min-h-0 flex-1 overflow-auto"
        style={{ opacity: query.isPlaceholderData ? 0.6 : 1 }}
      >
        {diff ? (
          <DiffBody
            // Which blocks have come into view is known per file.
            key={diff.path}
            diff={diff}
            highlights={highlights}
            layout={prefs.diffLayout}
            onExpand={full ? undefined : () => setFullFor(id)}
            staging={parts.staging}
            selected={parts.selected}
            workTree={'scope' in target && target.scope === 'unstaged'}
          />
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
