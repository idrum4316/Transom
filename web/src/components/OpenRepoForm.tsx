import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'
import { useNavigate } from 'react-router'
import { api } from '../api/client'
import { keys } from '../repo'
import { Icon } from './Icon'

/**
 * Opens a repository by its path on the server. Typing completes directory
 * names, since nobody remembers exact paths on a remote machine.
 */
export function OpenRepoForm({ onOpened }: { onOpened?: () => void }) {
  const qc = useQueryClient()
  const navigate = useNavigate()
  const [path, setPath] = useState('~/')
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)

  const completable = path.startsWith('/') || path.startsWith('~')
  const listing = useQuery({
    queryKey: ['dirs', path],
    queryFn: ({ signal }) => api.dirs(path, signal),
    enabled: completable,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  }).data

  async function open(target: string) {
    setPending(true)
    setError('')
    try {
      const info = await api.addRepo(target)
      await qc.invalidateQueries({ queryKey: keys.meta })
      onOpened?.()
      navigate(`/r/${encodeURIComponent(info.id)}/history`)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setPending(false)
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    if (path.trim()) void open(path.trim())
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div>
        <label className="label" htmlFor="repo-path">
          Path on the server
        </label>
        <input
          id="repo-path"
          className="field mono"
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="/home/you/project"
          autoFocus
          autoComplete="off"
          spellCheck={false}
        />
      </div>

      {listing && listing.entries.length > 0 && (
        <ul className="-mx-1 max-h-56 overflow-y-auto" aria-label="Directories">
          {listing.entries.map((entry) => (
            <li key={entry.path}>
              <button
                type="button"
                className="sb"
                onClick={() => (entry.repo ? void open(entry.path) : setPath(entry.path + '/'))}
              >
                <Icon name={entry.repo ? 'branch' : 'folder'} className="text-muted" />
                <span className="grow mono text-[12.5px]">{entry.name}</span>
                {entry.repo && <span className="meta">repository</span>}
              </button>
            </li>
          ))}
        </ul>
      )}

      {error && (
        <p className="m-0 text-[12.5px] text-del" role="alert">
          {error}
        </p>
      )}

      <div className="flex justify-end">
        <button className="tb tb-primary" type="submit" disabled={pending || !path.trim()}>
          {pending && <Icon name="spinner" />}
          Open repository
        </button>
      </div>
    </form>
  )
}
