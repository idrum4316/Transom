import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { tint } from '../lib/colors'
import { fullDate, initials, shortHash } from '../lib/format'
import { useColorOf, useCommitColors, useHeadColor } from '../lanes'
import { useCommit, useCommitBranches } from '../queries'
import { useRepoLinks } from '../repo'
import { useRepoId } from '../repoId'
import { DiffPane, Side } from './DiffView'
import { Counts, FileIcon, FilePath, KindChip } from './FileRow'
import { searchFor } from './history/lastSearch'

/** The file diff screen: a commit's files on the left, one file's diff on the right. */
export function DiffScreen() {
  const { hash = '' } = useParams()
  const [params] = useSearchParams()
  const colorOf = useColorOf()
  const headColor = useHeadColor()
  const commitColors = useCommitColors()
  const links = useRepoLinks()
  const repoId = useRepoId()
  const navigate = useNavigate()
  const { data: commit, error } = useCommit(hash)
  const branch = useCommitBranches(commit?.hash)?.[0]

  if (!commit) {
    return (
      <main className="flex-1 bg-panel p-6 text-muted">
        {error ? (
          <>
            Could not load this commit: {error.message}{' '}
            <Link to={links.history()} className="text-text">
              Back to history
            </Link>
          </>
        ) : (
          'Loading commit…'
        )}
      </main>
    )
  }

  // Carry the commit's lane colour over from the graph; fall back to the
  // colour of a branch that contains it.
  const color = commitColors.get(commit.hash) ?? (branch ? colorOf(branch) : headColor)
  const files = commit.files
  const path = params.get('path')
  const index = Math.max(0, files.findIndex((f) => f.path === path))
  const file = files[index]
  const go = (i: number) => navigate(links.diff(commit.hash, files[i].path), { replace: true })
  const short = shortHash(commit.hash)
  // Back to the history with this commit selected, which puts the list back where it was left.
  const back = links.history(commit.hash, searchFor(repoId, commit.hash))

  return (
    <>
      <nav
        aria-label="Files changed"
        className="hidden w-[300px] flex-none flex-col border-r border-line bg-panel md:flex"
      >
        <div className="flex h-[52px] flex-none items-center gap-2 border-b border-line px-4">
          <span className="text-small font-semibold">Files changed</span>
          <span className="cnt">{files.length}</span>
          <span className="mono ml-auto text-small text-add">+{commit.additions}</span>
          <span className="mono text-small text-del">−{commit.deletions}</span>
        </div>
        <div
          className="flex flex-none flex-col gap-2.5 border-b border-line px-4 py-3.5"
          style={{ background: tint(color, 9) }}
        >
          <div className="flex min-w-0 items-center gap-2 text-small text-muted">
            <span className="dot" style={{ background: color }} />
            <Link to={back} className="mono no-underline hover:underline" style={{ color }}>
              {short}
            </Link>
            {branch && (
              <>
                <span>on</span>
                <span className="mono truncate text-text">{branch}</span>
              </>
            )}
          </div>
          <p className="m-0 text-body leading-[1.35] font-semibold [overflow-wrap:anywhere]">{commit.subject}</p>
          <div className="flex min-w-0 items-center gap-2 text-small text-muted">
            <span className="av">{initials(commit.author)}</span>
            <span className="truncate">
              {commit.author} · {fullDate(commit.date)}
            </span>
          </div>
        </div>
        <div className="flex min-h-0 flex-col gap-0.5 overflow-y-auto px-2 py-2.5">
          {files.map((f, i) => (
            <Link
              key={f.path}
              className={`f flex-none${i === index ? ' font-medium' : ''}`}
              to={links.diff(commit.hash, f.path)}
              replace
              aria-current={i === index ? 'page' : undefined}
              style={i === index ? { background: tint(color, 13) } : undefined}
            >
              <FileIcon repo={f.submodule} />
              <FilePath path={f.path} oldPath={f.oldPath} />
              <KindChip kind={f.status} />
              <span className="mono ml-auto flex-none text-label font-normal text-muted">
                <Counts additions={f.additions} deletions={f.deletions} binary={f.binary} submodule={f.submodule} />
              </span>
            </Link>
          ))}
        </div>
      </nav>

      {file ? (
        <DiffPane
          target={{ commit: commit.hash, path: file.path, oldPath: file.oldPath }}
          subtitle={
            <>
              <span className="dot flex-none" style={{ background: color, width: 7, height: 7 }} />
              <span className="mono flex-none" style={{ color }}>
                {short}
              </span>
              <span className="truncate">{commit.subject}</span>
            </>
          }
          before={<Side label="Before" value={commit.parents[0] ? shortHash(commit.parents[0]) : 'nothing'} />}
          after={<Side label="After" value={short} />}
          onPrev={index > 0 ? () => go(index - 1) : undefined}
          onNext={index < files.length - 1 ? () => go(index + 1) : undefined}
          back={back}
        />
      ) : (
        <main className="flex-1 bg-panel p-6 text-muted">
          This commit changes no files.{' '}
          <Link to={back} className="text-text">
            Back to history
          </Link>
        </main>
      )}
    </>
  )
}
