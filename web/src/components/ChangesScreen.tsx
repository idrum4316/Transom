import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useActions } from '../actions'
import { api } from '../api/client'
import type { FileStatus } from '../api/types'
import { tint } from '../lib/colors'
import { plural, stateLabel } from '../lib/format'
import { modKey } from '../lib/platform'
import { canDiscard, isRepo, repoChange, wholeChange } from '../lib/submodule'
import { useHeadColor } from '../lanes'
import { useStatus } from '../queries'
import { useRepo, useRepoLinks } from '../repo'
import { useRepoId } from '../repoId'
import { DiffPane, Side } from './DiffView'
import { FileIcon, FilePath, KindChip } from './FileRow'
import { lastVisit, returnTo } from './history/lastSearch'
import { Icon, type IconName } from './Icon'
import { WithContextMenu, type MenuEntry } from './Menu'

interface Entry {
  file: FileStatus
  staged: boolean
}

function RowButton({ icon, label, onClick }: { icon: IconName; label: string; onClick: () => void }) {
  return (
    <button
      className="ib go"
      style={{ width: 24, height: 24 }}
      aria-label={label}
      title={label}
      onClick={onClick}
    >
      <Icon name={icon} size={14} />
    </button>
  )
}

interface SectionAction {
  label: string
  onClick: () => void
  danger?: boolean
}

function Section({
  title,
  count,
  actions = [],
  children,
}: {
  title: string
  count: number
  /** Buttons at the end of the heading, while the section has rows; false leaves one out. */
  actions?: (SectionAction | false)[]
  children: ReactNode
}) {
  const shown = count > 0 ? actions.filter((a) => a !== false) : []
  return (
    <section className="flex flex-col gap-0.5 px-2 pt-2.5">
      <div className="flex h-7 items-center gap-2 px-2">
        <h2 className="m-0 text-label font-semibold tracking-[0.06em] text-muted uppercase">{title}</h2>
        <span className="cnt">{count}</span>
        {shown.length > 0 && (
          <span className="ml-auto flex items-center gap-3">
            {shown.map((a) => (
              <button
                key={a.label}
                className={`text-small text-muted ${a.danger ? 'hover:text-del' : 'hover:text-text'}`}
                onClick={a.onClick}
              >
                {a.label}
              </button>
            ))}
          </span>
        )}
      </div>
      {children}
    </section>
  )
}

/** Message box and commit button. */
function Composer({ stagedCount }: { stagedCount: number }) {
  const { repoId, busy } = useRepo()
  const status = useStatus()
  const actions = useActions()
  const [message, setMessage] = useState('')
  const [amend, setAmend] = useState(false)
  const hasHead = !!status?.head

  // Amending starts from the message being replaced.
  async function toggleAmend(on: boolean) {
    setAmend(on)
    if (on && !message.trim()) {
      try {
        const last = await api.commit(repoId, 'HEAD')
        setMessage(last.body ? `${last.subject}\n\n${last.body}` : last.subject)
      } catch {
        // The box simply stays empty.
      }
    }
  }

  const canCommit = message.trim() !== '' && (stagedCount > 0 || amend) && !busy.commit
  async function commit() {
    if (!canCommit) return
    if (await actions.commit(message, amend)) {
      setMessage('')
      setAmend(false)
    }
  }
  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      void commit()
    }
  }

  const where = status?.branch || 'detached HEAD'
  return (
    <div className="flex flex-none flex-col gap-2.5 border-t border-line p-3">
      <label className="sr-only" htmlFor="commit-message">
        Commit message
      </label>
      <textarea
        id="commit-message"
        className="field min-h-[84px]"
        rows={3}
        placeholder="Summary of the change, then a blank line and details"
        value={message}
        onChange={(e) => setMessage(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {hasHead && (
        <label className="check text-small text-muted">
          <input type="checkbox" checked={amend} onChange={(e) => void toggleAmend(e.target.checked)} />
          Amend the last commit
        </label>
      )}
      <button
        className="tb tb-primary justify-center"
        disabled={!canCommit}
        title={`${modKey}+Enter`}
        onClick={() => void commit()}
      >
        {busy.commit && <Icon name="spinner" />}
        <span className="truncate">
          {amend ? 'Amend commit' : stagedCount > 0 ? `Commit ${plural(stagedCount, 'file')} to ${where}` : 'Commit'}
        </span>
      </button>
      {stagedCount === 0 && !amend && (
        <p className="m-0 text-small text-muted">Stage the changes you want in this commit.</p>
      )}
    </div>
  )
}

/** The working copy: stage, unstage, discard, review and commit. */
export function ChangesScreen() {
  const { busy } = useRepo()
  const status = useStatus()
  const headColor = useHeadColor()
  const links = useRepoLinks()
  const repoId = useRepoId()
  const actions = useActions()
  const navigate = useNavigate()
  const [params] = useSearchParams()

  const files = status?.files ?? []
  const staged: Entry[] = files.filter((f) => f.staged).map((file) => ({ file, staged: true }))
  const unstaged: Entry[] = files.filter((f) => f.unstaged).map((file) => ({ file, staged: false }))
  const all = [...staged, ...unstaged]

  // The selection follows the file as it moves between the two lists.
  const path = params.get('path')
  const wantStaged = params.get('staged') === '1'
  const current =
    all.find((e) => e.file.path === path && e.staged === wantStaged) ?? all.find((e) => e.file.path === path) ?? all[0]
  const index = current ? all.indexOf(current) : -1
  const go = (e: Entry) => navigate(links.changes(e.file.path, e.staged), { replace: true })

  // Back to the history as it was left, which puts the list back where it was.
  const ret = returnTo(lastVisit(repoId), { head: status?.head ?? '', clean: files.length === 0 })
  const back = links.history(ret.commit, ret.q)

  const active = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // Block body on purpose: scrollIntoView returns a promise in newer
    // browsers, and an effect must not return one.
    active.current?.scrollIntoView({ block: 'nearest' })
  }, [current?.file.path, current?.staged])

  const conflicts = files.filter((f) => f.conflict).length
  const state = status?.state ?? ''

  // Rows that cannot be staged or discarded whole (see wholeChange) offer
  // neither; their diff says why. A file with conflicts is staged once
  // resolved, but has no version to discard back to (see canDiscard).
  const rowMenu = (e: Entry) => (): MenuEntry[] => {
    const whole = wholeChange(e.file, e.staged)
    return [
      whole &&
        (e.staged
          ? { label: 'Unstage', icon: 'minus', onSelect: () => actions.unstage([e.file.path]) }
          : { label: 'Stage', icon: 'plus', onSelect: () => actions.stage([e.file.path]) }),
      !e.staged &&
        canDiscard(e.file) && {
          label: 'Discard changes…',
          icon: 'undo',
          danger: true,
          onSelect: () => actions.discard([e.file]),
        },
      whole && 'separator',
      { label: 'Copy path', icon: 'copy', onSelect: () => actions.copy(e.file.path, 'path') },
    ]
  }

  const row = (e: Entry) => {
    const isCurrent = e === current
    const kind = e.staged ? e.file.staged : e.file.unstaged
    const whole = wholeChange(e.file, e.staged)
    return (
      <WithContextMenu key={(e.staged ? 's:' : 'u:') + e.file.path} entries={rowMenu(e)}>
        <div
          ref={isCurrent ? active : undefined}
          className={`f flex-none${isCurrent ? ' font-medium' : ''}`}
          style={isCurrent ? { background: tint(headColor, 13) } : undefined}
        >
          <Link
            className="flex min-w-0 flex-1 items-center gap-2.5 self-stretch"
            to={links.changes(e.file.path, e.staged)}
            replace
            aria-current={isCurrent ? 'page' : undefined}
            onDoubleClick={
              whole ? () => (e.staged ? actions.unstage([e.file.path]) : actions.stage([e.file.path])) : undefined
            }
          >
            <FileIcon repo={isRepo(e.file)} />
            <FilePath path={e.file.path} oldPath={e.file.origPath} />
            <KindChip kind={kind} conflict={e.file.conflict} repo={repoChange(e.file, e.staged)} />
          </Link>
          <span className="inline-flex flex-none gap-0.5">
            {!whole ? null : e.staged ? (
              <RowButton icon="minus" label="Unstage" onClick={() => actions.unstage([e.file.path])} />
            ) : (
              <>
                {canDiscard(e.file) && (
                  <RowButton icon="undo" label="Discard changes" onClick={() => actions.discard([e.file])} />
                )}
                <RowButton icon="plus" label="Stage" onClick={() => actions.stage([e.file.path])} />
              </>
            )}
          </span>
        </div>
      </WithContextMenu>
    )
  }

  return (
    <>
      <nav aria-label="Working copy" className="flex w-[300px] flex-none flex-col border-r border-line bg-panel">
        <div className="flex h-[52px] flex-none items-center gap-2 border-b border-line px-4">
          <span className="text-small font-semibold">Working copy</span>
          <span className="cnt">{files.length}</span>
          <span className="ml-auto flex items-center gap-1.5 text-small text-muted">
            <span className="dot" style={{ background: headColor, width: 7, height: 7 }} />
            <span className="mono max-w-[130px] truncate">{status?.branch || 'detached'}</span>
          </span>
        </div>

        {state && (
          <div className="flex flex-none flex-col gap-2.5 border-b border-line px-4 py-3" style={{ background: tint('var(--del)', 9) }}>
            <p className="m-0 text-body font-semibold">{stateLabel(state)}</p>
            <p className="m-0 text-small leading-relaxed text-muted">
              {conflicts > 0
                ? `${plural(conflicts, 'file')} with conflicts. Edit them to resolve, stage them, then continue.`
                : 'No conflicts left. Continue to finish, or abort to go back.'}
            </p>
            <div className="flex gap-2">
              {state !== 'bisect' && (
                <button
                  className="tb tb-primary h-8 flex-1 justify-center"
                  disabled={conflicts > 0 || busy.continue}
                  onClick={() => actions.resolve('continue', state)}
                >
                  Continue
                </button>
              )}
              <button
                className="tb h-8 flex-1 justify-center"
                disabled={busy.abort}
                onClick={() => actions.resolve('abort', state)}
              >
                Abort
              </button>
            </div>
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-2.5">
          {files.length === 0 ? (
            <p className="m-0 px-4 py-6 text-body leading-relaxed text-muted">
              Nothing to commit. Edits you make on the server show up here within a few seconds.
            </p>
          ) : (
            <>
              <Section title="Staged" count={staged.length} actions={[{ label: 'Unstage all', onClick: actions.unstageAll }]}>
                {staged.map(row)}
                {staged.length === 0 && <p className="m-0 px-2.5 py-1 text-small text-muted">Nothing staged yet.</p>}
              </Section>
              <Section
                title="Changes"
                count={unstaged.length}
                actions={[
                  files.some(canDiscard) && {
                    label: 'Discard all',
                    danger: true,
                    onClick: () => actions.discardAll(files),
                  },
                  { label: 'Stage all', onClick: actions.stageAll },
                ]}
              >
                {unstaged.map(row)}
              </Section>
              {status?.truncated && (
                <p className="m-0 px-4 py-2 text-small text-muted">Too many changed files to list them all.</p>
              )}
            </>
          )}
        </div>

        <Composer stagedCount={staged.length} />
      </nav>

      {current ? (
        <DiffPane
          live
          target={{
            scope: current.staged ? 'staged' : 'unstaged',
            path: current.file.path,
            oldPath: current.staged ? current.file.origPath : undefined,
          }}
          subtitle={
            <>
              <span className="dot flex-none" style={{ background: headColor, width: 7, height: 7 }} />
              <span className="truncate">{current.staged ? 'Staged for the next commit' : 'Not staged'}</span>
            </>
          }
          before={<Side label="Before" value={current.staged || current.file.conflict ? 'HEAD' : 'staged'} />}
          after={<Side label="After" value={current.staged ? 'staged' : 'working copy'} />}
          onPrev={index > 0 ? () => go(all[index - 1]) : undefined}
          onNext={index < all.length - 1 ? () => go(all[index + 1]) : undefined}
          back={back}
          extra={
            !wholeChange(current.file, current.staged) ? undefined : current.staged ? (
              <button className="tb" onClick={() => actions.unstage([current.file.path])}>
                <Icon name="minus" />
                {current.file.submodule ? 'Unstage submodule' : 'Unstage file'}
              </button>
            ) : (
              <button className="tb" onClick={() => actions.stage([current.file.path])}>
                <Icon name="plus" />
                {current.file.submodule ? 'Stage submodule' : 'Stage file'}
              </button>
            )
          }
          staging={
            // A conflicted file's diff is against HEAD, with the markers in it: it is staged whole.
            // A submodule or nested repository has no lines to pick.
            current.file.conflict || isRepo(current.file)
              ? undefined
              : {
                  verb: current.staged ? 'Unstage' : 'Stage',
                  busy: !!(busy.stage || busy.unstage || busy.discard || busy['discard-lines']),
                  apply: (diff, lines) => {
                    const body = { path: diff.path, version: diff.version ?? '', ...lines }
                    return current.staged
                      ? actions.unstageLines({ ...body, oldPath: diff.oldPath })
                      : actions.stageLines(body)
                  },
                  discard: current.staged ? undefined : actions.discardLines,
                }
          }
        />
      ) : (
        <main className="flex min-w-0 flex-1 flex-col bg-panel">
          <div className="flex min-h-[52px] items-center gap-3 border-b border-line px-4 py-2">
            <Link className="tb" to={back}>
              <Icon name="arrow-left" />
              History
            </Link>
          </div>
          <div className="grid flex-1 place-items-center p-6 text-center text-muted">
            <div>
              <Icon name="check" size={28} className="mx-auto mb-3" style={{ color: 'var(--add)' }} />
              <p className="m-0 text-title font-medium text-text">Working copy clean</p>
              <p className="m-0 mt-1 text-body">Everything is committed.</p>
            </div>
          </div>
        </main>
      )}
    </>
  )
}
