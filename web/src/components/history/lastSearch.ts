/** A history as it was last shown: its search, and the commit selected in it. */
export interface HistoryVisit {
  q: string
  selected: string
}

/** The history last shown in each repository. */
const visits = new Map<string, HistoryVisit>()

export function rememberSearch(repoId: string, q: string, selected: string) {
  visits.set(repoId, { q, selected })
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
