import { createContext, useContext } from 'react'

/**
 * The open repository's id. Kept apart from RepoContext so the data hooks in
 * queries.ts can read it without re-rendering whenever UI state changes.
 */
export const RepoIdContext = createContext<string | null>(null)

export function useRepoId(): string {
  const id = useContext(RepoIdContext)
  if (id === null) throw new Error('useRepoId must be used inside RepoProvider')
  return id
}
