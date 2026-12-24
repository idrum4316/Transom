import { useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import type { Commit, CompareMode, Comparison } from '../api/types'
import { useCommitColors, useHeadColor } from '../lanes'
import { explain, isHash, revName, type Compared } from '../lib/compare'
import { plural, relativeDate, shortHash } from '../lib/format'
import { useComparison, useRefs, useStatus } from '../queries'
import { useRepoLinks } from '../repo'
import { useRepoId } from '../repoId'
import { DiffPane, Side } from './DiffView'
import { FileNav, FilesHeading } from './FileLists'
import { lastVisit, searchFor } from './history/lastSearch'
import { Icon } from './Icon'
import { RevPicker } from './RevPicker'

const modes: { mode: CompareMode; label: string; title: string }[] = [
  { mode: 'merge-base', label: 'Since diverging', title: 'What changed on the second since it diverged from the first' },
  { mode: 'direct', label: 'Direct', title: 'Every difference between the two as they are' },
]
// Offered only on a range picked in the history.
const rangeMode = { mode: 'range' as const, label: 'Range', title: 'The commits from the first to the second, both included' }

const parseMode = (s: string | null): CompareMode => (s === 'direct' || s === 'range' ? s : 'merge-base')

/** Commits only one side has, folded away until asked for. */
function CommitList({ title, commits, total }: { title: string; commits: Commit[]; total: number }) {
  const links = useRepoLinks()
  const [open, setOpen] = useState(false)
  if (total === 0) return null
  return (
    <div>
      <button className="sb" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'chevron-down' : 'chevron-right'} className="text-muted" />
        <span className="grow text-small" title={title}>
          {title}
        </span>
        <span className="cnt">{total}</span>
      </button>
      {open && (
        <div className="max-h-[30vh] overflow-y-auto">
          {commits.map((c) => (
            <Link
              key={c.hash}
              className="sb"
              to={links.history(c.hash)}
              title={`${c.subject}\n${c.author}, ${relativeDate(c.date)}`}
            >
              <span className="mono flex-none text-label text-muted">{shortHash(c.hash)}</span>
              <span className="grow text-small">{c.subject}</span>
            </Link>
          ))}
          {commits.length < total && (
            <p className="m-0 px-2.5 py-1.5 text-small text-muted">and {total - commits.length} older</p>
          )}
        </div>
      )}
    </div>
  )
}

/** Two branches, tags or commits side by side: their commits and files on the left, one file's diff on the right. */
export function CompareScreen() {
  const [params] = useSearchParams()
  const refs = useRefs()
  const status = useStatus()
  const links = useRepoLinks()
  const navigate = useNavigate()

  // With nothing chosen, start from the checked-out branch and the default one.
  const trunk = refs?.defaultBranch
  const branch = status?.branch
  const from = params.get('from') ?? (trunk ? `refs/heads/${trunk}` : undefined)
  const to = params.get('to') ?? (branch && trunk && branch !== trunk ? `refs/heads/${branch}` : undefined)
  const mode = parseMode(params.get('mode'))
  const path = params.get('path')

  const show = (next: Partial<Compared>) =>
    navigate(links.compare({ from, to, mode, ...next }, path ?? undefined), { replace: true })
  // A range is between two commits of the history; other choices are compared as branches are.
  const pick = (next: Partial<Compared>) => show(mode === 'range' ? { mode: 'merge-base', ...next } : next)
  const swap = () => pick({ from: to, to: from })

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-4 py-2">
        <h1 className="m-0 mr-1 text-title font-semibold">Compare</h1>
        <RevPicker label="From" rev={from} onPick={(from) => pick({ from })} />
        <button className="tb px-2.5" aria-label="Swap the two sides" title="Swap" disabled={!from || !to} onClick={swap}>
          <Icon name="swap" />
        </button>
        <RevPicker label="To" rev={to} onPick={(to) => pick({ to })} />
        <div className="flex-[1_1_10px]" />
        <div role="group" aria-label="What to compare" className="inline-flex rounded-[9px] bg-chip p-[3px]">
          {(mode === 'range' ? [...modes, rangeMode] : modes).map((m) => (
            <button
              key={m.mode}
              className="seg"
              title={m.title}
              aria-pressed={m.mode === mode}
              onClick={() => show({ mode: m.mode })}
            >
              {m.label}
            </button>
          ))}
        </div>
      </div>
      <div className="flex min-h-0 flex-1">
        {from && to ? (
          <Result compared={{ from, to, mode }} path={path} onSwap={swap} />
        ) : (
          <main className="flex-1 bg-panel p-6 text-muted">
            <p className="m-0">Choose two branches, tags or commits to compare.</p>
            <p className="mt-2 mb-0">
              To compare commits, go to the{' '}
              <Link to={links.history()} className="text-text">
                history
              </Link>
              , select one and Ctrl-click (⌘-click) another, or Shift-click to take in every commit between.
            </p>
          </main>
        )}
      </div>
    </div>
  )
}

function Result({ compared, path, onSwap }: { compared: Compared; path: string | null; onSwap: () => void }) {
  const { from, to, mode = 'merge-base' } = compared
  const links = useRepoLinks()
  const navigate = useNavigate()
  const headColor = useHeadColor()
  const commitColors = useCommitColors()
  const back = useBackTo(compared)
  const { data: c, error, isPlaceholderData } = useComparison(compared)
  const [fromName, toName] = [revName(from), revName(to)]

  if (!c) {
    return (
      <main className="flex-1 bg-panel p-6 text-muted">
        {error ? `Could not compare these: ${error.message}` : 'Comparing…'}
      </main>
    )
  }

  const color = commitColors.get(c.to) ?? headColor
  const { files } = c
  const index = Math.max(0, files.findIndex((f) => f.path === path))
  const file = files[index]
  const go = (i: number) => navigate(links.compare(compared, files[i].path), { replace: true })
  const loading = { opacity: isPlaceholderData ? 0.6 : 1 }

  return (
    <>
      <nav
        aria-label="Comparison"
        className="hidden w-[300px] flex-none flex-col border-r border-line bg-panel md:flex"
        style={loading}
      >
        <div className="flex flex-none flex-col gap-1 border-b border-line px-2 py-2.5">
          <p className="m-0 px-2.5 pb-1 text-small leading-normal text-muted [overflow-wrap:anywhere]">
            {explain(c, mode, fromName, toName)}
          </p>
          <CommitList
            title={c.mode === 'range' ? 'Commits' : `Only on ${toName}`}
            commits={c.aheadCommits}
            total={c.ahead}
          />
          <CommitList title={`Only on ${fromName}`} commits={c.behindCommits} total={c.behind} />
        </div>
        <div className="flex h-[44px] flex-none items-center gap-2 border-b border-line px-4">
          <FilesHeading {...c} />
        </div>
        <FileNav files={files} index={index} color={color} to={(p) => links.compare(compared, p)} />
      </nav>

      {file ? (
        <DiffPane
          target={{ commit: c.to, base: c.base, path: file.path, oldPath: file.oldPath }}
          subtitle={
            <span className="mono truncate">
              {fromName} → {toName}
            </span>
          }
          before={<Side label="Before" value={beforeName(c, fromName)} />}
          after={<Side label="After" value={toName} />}
          onPrev={index > 0 ? () => go(index - 1) : undefined}
          onNext={index < files.length - 1 ? () => go(index + 1) : undefined}
          back={back}
        />
      ) : (
        <main className="flex-1 bg-panel p-6 text-muted" style={loading}>
          {c.mode === 'merge-base' && c.ahead === 0 && c.behind > 0 ? (
            <>
              <span className="mono text-small text-text">{toName}</span> has nothing that{' '}
              <span className="mono text-small text-text">{fromName}</span> does not. It is{' '}
              {plural(c.behind, 'commit')} behind.{' '}
              <button className="text-text underline" onClick={onSwap}>
                Swap to see them
              </button>
            </>
          ) : c.from === c.to && c.mode !== 'range' ? (
            'Both are the same commit.'
          ) : (
            'No files differ.'
          )}
        </main>
      )}
    </>
  )
}

/** What the old side of a comparison's diffs is. */
function beforeName(c: Comparison, fromName: string): string {
  if (c.mode === 'range') {
    const first = c.aheadCommits.find((x) => x.hash === c.from)
    return first?.parents.length === 0 ? 'nothing' : `parent of ${fromName}`
  }
  return c.base === c.from ? fromName : `${shortHash(c.base)}, where they diverged`
}

/** The history to go back to: with both commits selected again when they were picked there. */
function useBackTo({ from, to, mode }: Compared): string {
  const links = useRepoLinks()
  const repoId = useRepoId()
  if (!isHash(from) || !isHash(to)) return links.history()
  // The one selected first is where the list was left.
  const [first, vs] = lastVisit(repoId)?.selected === from ? [from, to] : [to, from]
  return links.history(first, searchFor(repoId, first), { vs, range: mode === 'range' })
}
