import type { ReactNode } from 'react'
import { Link } from 'react-router'
import type { FileChange } from '../api/types'
import { tint } from '../lib/colors'
import { Counts, DiffBars, FileIcon, FilePath, KindChip } from './FileRow'

interface Changes {
  files: FileChange[]
  additions: number
  deletions: number
}

/** "Files changed", how many, and their line counts added up. */
export function FilesHeading({ files, additions, deletions }: Changes) {
  return (
    <>
      <span className="text-small font-semibold">Files changed</span>
      <span className="cnt">{files.length}</span>
      <span className="mono ml-auto text-small text-add">+{additions}</span>
      <span className="mono text-small text-del">−{deletions}</span>
    </>
  )
}

/** The files a commit or comparison changes, for a details panel; each links to its diff. */
export function ChangedFiles({
  changes,
  to,
  empty,
}: {
  changes: Changes
  to: (path: string) => string
  /** Said when there are none. */
  empty: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2 px-0.5 pb-1.5">
        <FilesHeading {...changes} />
      </div>
      {changes.files.map((f) => (
        <Link key={f.path} className="f" to={to(f.path)}>
          <FileIcon repo={f.submodule} />
          <FilePath path={f.path} oldPath={f.oldPath} />
          <KindChip kind={f.status} />
          {/* A submodule has no lines to count: its label takes the place of the bars. */}
          {!f.submodule && <DiffBars additions={f.additions} deletions={f.deletions} />}
          <span className={`mono flex-none text-right text-label text-muted ${f.submodule ? 'ml-auto' : 'w-12'}`}>
            <Counts additions={f.additions} deletions={f.deletions} binary={f.binary} submodule={f.submodule} />
          </span>
        </Link>
      ))}
      {changes.files.length === 0 && <p className="m-0 px-2.5 text-small text-muted">{empty}</p>}
    </div>
  )
}

/** The files beside a diff, with the one shown marked. */
export function FileNav({
  files,
  index,
  color,
  to,
}: {
  files: FileChange[]
  /** Which file is shown. */
  index: number
  color: string
  to: (path: string) => string
}) {
  return (
    <div className="flex min-h-0 flex-col gap-0.5 overflow-y-auto px-2 py-2.5">
      {files.map((f, i) => (
        <Link
          key={f.path}
          className={`f flex-none${i === index ? ' font-medium' : ''}`}
          to={to(f.path)}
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
  )
}
