import { WIP } from './useHistoryRows'

/** A history as it was last shown. */
export interface HistoryVisit {
  /** Its search, or '' for none. */
  q: string
  /** The commit it showed selected, chosen or by default. */
  selected: string
  /** Whether that commit was chosen, rather than shown by default (HEAD, or the best match). */
  chosen: boolean
  /** HEAD at the time. */
  head: string
}

/** The history last shown in each repository. */
const visits = new Map<string, HistoryVisit>()

export function rememberVisit(repoId: string, visit: HistoryVisit) {
  visits.set(repoId, visit)
}

/** The history last shown in the repository, if it has been shown. */
export function lastVisit(repoId: string): HistoryVisit | undefined {
  return visits.get(repoId)
}

/**
 * The search to return to when going back to the history at `commit`: the
 * one it was last selected in, so the list comes back as it was left.
 */
export function searchFor(repoId: string, commit: string): string {
  const s = visits.get(repoId)
  return s && s.selected === commit ? s.q : ''
}

/**
 * Where to go back to in the history from the working copy: the search it
 * was left in, and the commit chosen there, if that commit is still there to
 * show. Without one the history shows its default, which follows HEAD.
 */
export function returnTo(
  visit: HistoryVisit | undefined,
  now: { head: string; clean: boolean },
): { commit?: string; q?: string } {
  if (!visit) return {}
  const { q, selected, chosen, head } = visit
  // HEAD then may have been amended away; the new HEAD is the one to show.
  const stale =
    !chosen || (selected === WIP ? now.clean : selected === head && now.head !== head)
  return { commit: stale ? undefined : selected, q: q || undefined }
}
