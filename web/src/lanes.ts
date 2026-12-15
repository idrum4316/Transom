/**
 * Lane colours: of branches, derived from refs, and of commits, as the
 * history graph last laid them out in this repository.
 */
import { createContext, useContext, useMemo, useSyncExternalStore } from 'react'
import { branchColors, laneColor, type ColorOf } from './lib/colors'
import { useRefs, useStatus } from './queries'

/** Lane colour of a branch, shared by the sidebar, graph and ref chips. */
export function useColorOf(): ColorOf {
  const refs = useRefs()
  return useMemo<ColorOf>(() => {
    if (!refs) return () => laneColor(0)
    return branchColors(
      refs.branches,
      refs.defaultBranch,
      refs.remotes.map((r) => r.name),
    )
  }, [refs])
}

/** Lane colour of the checked-out branch. */
export function useHeadColor(): string {
  const colorOf = useColorOf()
  const branch = useStatus()?.branch
  return branch ? colorOf(branch) : laneColor(0)
}

/**
 * Colours of commits in one repository, as the history graph laid them out,
 * so other screens can carry a commit's colour with it. Components subscribe
 * to it, so they update when the graph does.
 */
export class CommitColors {
  private colors: ReadonlyMap<string, string> = new Map()
  private listeners = new Set<() => void>()

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  /** The colours as of now; a new map each time any changes. */
  snapshot = (): ReadonlyMap<string, string> => this.colors

  /** Records the colour of each commit, notifying subscribers if any changed. */
  record(entries: Iterable<readonly [hash: string, color: string]>) {
    let next: Map<string, string> | null = null
    for (const [hash, color] of entries) {
      if ((next ?? this.colors).get(hash) === color) continue
      next ??= new Map(this.colors)
      next.set(hash, color)
    }
    if (!next) return
    this.colors = next
    for (const listener of this.listeners) listener()
  }
}

/** The open repository's commit colours; RepoProvider gives each repository its own. */
export const CommitColorsContext = createContext<CommitColors | null>(null)

function useCommitColorStore(): CommitColors {
  const store = useContext(CommitColorsContext)
  if (!store) throw new Error('commit colours must be used inside RepoProvider')
  return store
}

/** Lane colours of the commits the history graph has laid out, by hash. */
export function useCommitColors(): ReadonlyMap<string, string> {
  const store = useCommitColorStore()
  return useSyncExternalStore(store.subscribe, store.snapshot)
}

/** Records lane colours of commits for other screens; used by the history graph. */
export function useRecordCommitColors(): CommitColors['record'] {
  const store = useCommitColorStore()
  return useMemo(() => store.record.bind(store), [store])
}
