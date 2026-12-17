import { Link } from 'react-router'
import type { CommitDetail } from '../api/types'
import { commitCommands as cc, useRepoCtx, type CommitCtx } from '../commands'
import { useColorOf, useHeadColor } from '../lanes'
import { fullDate, initials, plural, reflow, shortHash } from '../lib/format'
import { isRepo, repoChange } from '../lib/submodule'
import { useCommit, useCommitBranches, useStatus } from '../queries'
import { useRepoLinks } from '../repo'
import { Counts, DiffBars, FileIcon, FilePath, KindChip } from './FileRow'
import { Icon } from './Icon'

const asideClass =
  'flex w-full flex-none flex-col gap-[18px] overflow-y-auto border-t border-line bg-panel2 px-[18px] pt-[18px] pb-5 md:w-[380px] md:border-t-0 md:border-l max-md:max-h-[45%]'

function Meta({ commit, color }: { commit: CommitDetail; color: string }) {
  const status = useStatus()
  const colorOf = useColorOf()
  const links = useRepoLinks()
  const branches = useCommitBranches(commit.hash) ?? []
  const branch = branches.find((b) => b === status?.branch) ?? branches[0]
  const more = branches.length - 1
  const committed = commit.committer !== commit.author || Math.abs(commit.commitDate - commit.date) > 60

  return (
    <div className="grid grid-cols-[84px_minmax(0,1fr)] items-center gap-y-2.5 text-body">
      <span className="text-muted">Author</span>
      <span className="flex min-w-0 items-center gap-2" title={commit.email}>
        <span className="av">{initials(commit.author)}</span>
        <span className="truncate">{commit.author}</span>
      </span>
      <span className="text-muted">Date</span>
      <span>{fullDate(commit.date)}</span>
      {committed && (
        <>
          <span className="text-muted">Committed</span>
          <span className="truncate" title={commit.committerEmail}>
            {commit.committer !== commit.author && `${commit.committer}, `}
            {fullDate(commit.commitDate)}
          </span>
        </>
      )}
      <span className="text-muted">{commit.parents.length > 1 ? 'Parents' : 'Parent'}</span>
      <span className="mono flex flex-wrap gap-x-2.5">
        {commit.parents.length === 0 && <span className="font-sans text-muted">none (first commit)</span>}
        {commit.parents.map((p) => (
          <Link key={p} to={links.history(p)} className="no-underline hover:underline" style={{ color }}>
            {shortHash(p)}
          </Link>
        ))}
      </span>
      {branch && (
        <>
          <span className="text-muted">On branch</span>
          <span className="flex min-w-0 items-center gap-2">
            <span className="dot" style={{ background: colorOf(branch) }} />
            <span className="mono truncate text-small" title={branches.join('\n')}>
              {branch}
            </span>
            {more > 0 && <span className="flex-none text-muted">· +{more} more</span>}
            {more === 0 && commit.head && status && status.ahead > 0 && (
              <span className="flex-none text-muted">· {status.ahead} ahead</span>
            )}
          </span>
        </>
      )}
    </div>
  )
}

/** The right-hand panel of the history screen: one commit in detail. */
export function CommitDetails({ rev, color }: { rev: string; color: string }) {
  const headColor = useHeadColor()
  const links = useRepoLinks()
  const repo = useRepoCtx()
  const { data: commit, error } = useCommit(rev)

  if (error && !commit) {
    return (
      <aside aria-label="Commit details" className={asideClass}>
        <p className="m-0 text-muted">Could not load this commit: {error.message}</p>
      </aside>
    )
  }
  if (!commit) {
    return <aside aria-label="Commit details" className={asideClass} aria-busy="true" />
  }
  const ctx: CommitCtx = { ...repo, hash: commit.hash, subject: commit.subject, isHead: commit.head === true }

  return (
    <aside aria-label="Commit details" className={asideClass}>
      <div className="flex items-center gap-2 text-small text-muted">
        <span>Commit</span>
        <span className="mono text-text">{shortHash(commit.hash)}</span>
        <button
          className="ib"
          aria-label={cc.copyHash.label(ctx)}
          onClick={() => cc.copyHash.run(ctx)}
        >
          <Icon name="copy" size={14} />
        </button>
        {commit.head && (
          <span className="ref ml-auto" style={{ background: headColor, color: 'var(--onl)' }}>
            HEAD
          </span>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <h1 className="m-0 text-heading leading-[1.3] font-semibold tracking-[-0.01em] [overflow-wrap:anywhere]">
          {commit.subject}
        </h1>
        {commit.body && (
          <p className="m-0 text-body leading-[1.55] whitespace-pre-wrap text-muted [overflow-wrap:anywhere]">
            {reflow(commit.body)}
          </p>
        )}
      </div>

      <Meta commit={commit} color={color} />

      <div className="h-px flex-none bg-line" />

      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2 px-0.5 pb-1.5">
          <span className="text-small font-semibold">Files changed</span>
          <span className="cnt">{commit.files.length}</span>
          <span className="mono ml-auto text-small text-add">+{commit.additions}</span>
          <span className="mono text-small text-del">−{commit.deletions}</span>
        </div>
        {commit.files.map((f) => (
          <Link key={f.path} className="f" to={links.diff(commit.hash, f.path)}>
            <FileIcon repo={f.submodule} />
            <FilePath path={f.path} oldPath={f.oldPath} />
            <KindChip kind={f.status} />
            {/* A submodule has no lines to count: its label takes the place of the bars. */}
            {!f.submodule && <DiffBars additions={f.additions} deletions={f.deletions} />}
            <span
              className={`mono flex-none text-right text-label text-muted ${f.submodule ? 'ml-auto' : 'w-12'}`}
            >
              <Counts additions={f.additions} deletions={f.deletions} binary={f.binary} submodule={f.submodule} />
            </span>
          </Link>
        ))}
        {commit.files.length === 0 && (
          <p className="m-0 px-2.5 text-small text-muted">
            {commit.parents.length > 1 ? 'A clean merge: no changes of its own.' : 'No files changed.'}
          </p>
        )}
      </div>

      <div className="mt-auto grid grid-cols-3 gap-2 pt-2">
        {[cc.cherryPick, cc.revert, cc.createBranch].map((cmd) => (
          <button
            key={cmd.id}
            className="tb justify-center px-2"
            title={cmd.label(ctx)}
            disabled={!cmd.enabled(ctx)}
            onClick={() => cmd.run(ctx)}
          >
            {cmd.short ?? cmd.label(ctx)}
          </button>
        ))}
      </div>
    </aside>
  )
}

/** Shown in place of commit details when the uncommitted-changes row is selected. */
export function WorkingCopySummary() {
  const status = useStatus()
  const headColor = useHeadColor()
  const links = useRepoLinks()
  const files = status?.files ?? []
  const staged = files.filter((f) => f.staged).length

  return (
    <aside aria-label="Uncommitted changes" className={asideClass}>
      <div className="flex items-center gap-2 text-small text-muted">
        <span className="dot" style={{ background: headColor }} />
        <span>Working copy</span>
        <span className="mono text-text">{status?.branch || 'detached HEAD'}</span>
      </div>
      <div className="flex flex-col gap-2">
        <h1 className="m-0 text-heading leading-[1.3] font-semibold tracking-[-0.01em]">Uncommitted changes</h1>
        <p className="m-0 text-body leading-[1.55] text-muted">
          {plural(files.length, 'file')} changed, {staged} staged for the next commit.
        </p>
      </div>
      <div className="h-px flex-none bg-line" />
      <div className="flex flex-col gap-1">
        {files.map((f) => (
          <Link key={f.path} className="f" to={links.changes(f.path, !f.unstaged)}>
            <FileIcon repo={isRepo(f)} />
            <FilePath path={f.path} oldPath={f.origPath} />
            <KindChip kind={f.unstaged ?? f.staged} conflict={f.conflict} repo={repoChange(f, !f.unstaged)} />
            <span className="ml-auto flex-none text-small text-muted">{f.staged ? 'staged' : ''}</span>
          </Link>
        ))}
      </div>
      <div className="mt-auto pt-2">
        <Link className="tb tb-primary w-full justify-center" to={links.changes()}>
          Review and commit
        </Link>
      </div>
    </aside>
  )
}
