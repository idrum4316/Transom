import { useMatch, useSearchParams } from 'react-router'
import { isHash } from '../../lib/compare'
import { useStatus } from '../../queries'
import { useRepoLinks } from '../../repo'
import { useRepoId } from '../../repoId'
import { lastVisit, returnTo, searchFor } from './lastSearch'

/**
 * Where the History tab goes: from another screen, back to the history as
 * it was left; from the history itself, to how it opens by default.
 */
export function useHistoryLink(): string {
  const links = useRepoLinks()
  const repoId = useRepoId()
  const status = useStatus()
  const [params] = useSearchParams()
  const onHistory = useMatch('/r/:repoId/history') !== null
  const onCompare = useMatch('/r/:repoId/compare') !== null
  const commit = useMatch('/r/:repoId/commit/:hash')?.params.hash

  if (onHistory) return links.history()
  // With the commit whose diff is open selected, which puts the list back where it was left.
  if (commit) return links.history(commit, searchFor(repoId, commit))

  const visit = lastVisit(repoId)
  const from = params.get('from')
  const to = params.get('to')
  // With both commits compared selected again, as when they were picked there.
  if (onCompare && from && to && isHash(from) && isHash(to)) {
    // The one selected first is where the list was left.
    const [first, vs] = visit?.selected === from ? [from, to] : [to, from]
    return links.history(first, searchFor(repoId, first), { vs, range: params.get('mode') === 'range' })
  }
  const ret = returnTo(visit, { head: status?.head ?? '', clean: status?.files.length === 0 })
  return links.history(ret.commit, ret.q)
}
