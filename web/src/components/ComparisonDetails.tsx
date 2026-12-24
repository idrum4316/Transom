import { Link } from 'react-router'
import { explain, type Compared } from '../lib/compare'
import { plural, shortHash } from '../lib/format'
import { useCommit, useComparison } from '../queries'
import { useRepoLinks } from '../repo'
import { asideClass } from './CommitDetails'
import { ChangedFiles } from './FileLists'
import { Icon } from './Icon'

/** One of the two commits compared: its hash and subject. */
function End({ label, rev }: { label: string; rev: string }) {
  const links = useRepoLinks()
  const { data, isPlaceholderData } = useCommit(rev)
  return (
    <>
      <span className="text-muted">{label}</span>
      <span className="flex min-w-0 items-center gap-2">
        <Link className="mono flex-none text-small text-text no-underline hover:underline" to={links.history(rev)}>
          {shortHash(rev)}
        </Link>
        <span className="truncate" title={data?.subject}>
          {isPlaceholderData ? '' : data?.subject}
        </span>
      </span>
    </>
  )
}

/** Shown in place of commit details when two commits, or a range, are selected in the history. */
export function ComparisonDetails({ compared, onClear }: { compared: Compared; onClear: () => void }) {
  const { from, to, mode = 'merge-base' } = compared
  const links = useRepoLinks()
  const { data: c, error, isPlaceholderData } = useComparison(compared)
  const range = c?.mode === 'range'

  return (
    <aside aria-label="Comparison" className={asideClass} aria-busy={!c && !error}>
      <div className="flex items-center gap-2 text-small text-muted">
        <span>Comparison</span>
        <button className="ib ml-auto" aria-label="Clear the comparison" title="Clear" onClick={onClear}>
          <Icon name="x" size={14} />
        </button>
      </div>
      {error && !c && <p className="m-0 text-muted">Could not compare these commits: {error.message}</p>}
      {c && (
        <div className="flex flex-1 flex-col gap-[18px]" style={{ opacity: isPlaceholderData ? 0.6 : 1 }}>
          <div className="flex flex-col gap-2">
            <h1 className="m-0 text-heading leading-[1.3] font-semibold tracking-[-0.01em]">
              {range ? `${plural(c.ahead, 'commit')} together` : 'Two commits'}
            </h1>
            <p className="m-0 text-body leading-[1.55] text-muted">
              {explain(c, mode, shortHash(from), shortHash(to))}
              {!range && c.ahead > 0 && ` ${shortHash(to)} has ${plural(c.ahead, 'commit')} the other does not.`}
              {!range && c.behind > 0 && ` ${shortHash(from)} has ${plural(c.behind, 'commit')} the other does not.`}
            </p>
          </div>
          <div className="grid grid-cols-[84px_minmax(0,1fr)] items-center gap-y-2.5 text-body">
            <End label="From" rev={from} />
            <End label="To" rev={to} />
          </div>
          <div className="h-px flex-none bg-line" />
          <ChangedFiles
            changes={c}
            to={(path) => links.compare(compared, path)}
            empty="The files are the same on both sides."
          />
          <div className="mt-auto pt-2">
            <Link className="tb tb-primary w-full justify-center" to={links.compare(compared)}>
              Open comparison
            </Link>
          </div>
        </div>
      )}
    </aside>
  )
}
