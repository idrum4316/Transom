import { Dialog } from 'radix-ui'
import { useState, type FormEvent, type ReactNode } from 'react'
import { useActions } from '../actions'
import type { ActionBodies } from '../api/actions'
import { shortHash } from '../lib/format'
import { useRefs, useStatus } from '../queries'
import { useRepo, type DialogState } from '../repo'
import { Icon } from './Icon'
import { OpenRepoForm } from './OpenRepoForm'

export function Modal({
  title,
  description,
  onClose,
  children,
}: {
  title: string
  description?: ReactNode
  onClose: () => void
  children: ReactNode
}) {
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim" />
        <Dialog.Content className="dialog" {...(description ? {} : { 'aria-describedby': undefined })}>
          <Dialog.Title asChild>
            <h2>{title}</h2>
          </Dialog.Title>
          {description ? (
            <Dialog.Description className="mt-2 mb-4 text-body leading-relaxed text-muted">
              {description}
            </Dialog.Description>
          ) : (
            <div className="h-4" />
          )}
          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Buttons({
  confirm,
  danger,
  pending,
  disabled,
  onCancel,
}: {
  confirm: string
  danger?: boolean
  pending: boolean
  disabled?: boolean
  onCancel: () => void
}) {
  return (
    <div className="mt-5 flex justify-end gap-2">
      <button type="button" className="tb" onClick={onCancel}>
        Cancel
      </button>
      <button type="submit" className={`tb ${danger ? 'tb-danger' : 'tb-primary'}`} disabled={pending || disabled}>
        {pending && <Icon name="spinner" />}
        {confirm}
      </button>
    </div>
  )
}

/** Runs the submit handler, showing progress and closing on success. */
function useSubmit(onClose: () => void) {
  const [pending, setPending] = useState(false)
  const submit = (fn: () => Promise<unknown> | void) => async (e: FormEvent) => {
    e.preventDefault()
    setPending(true)
    try {
      const ok = await fn()
      if (ok !== false) onClose()
    } finally {
      setPending(false)
    }
  }
  return { pending, submit }
}

function BranchDialog({ d, onClose }: { d: Extract<DialogState, { type: 'branch' }>; onClose: () => void }) {
  const { run } = useRepo()
  const status = useStatus()
  const [name, setName] = useState('')
  const [checkout, setCheckout] = useState(true)
  const { pending, submit } = useSubmit(onClose)
  const from = d.startLabel ?? (status?.branch || 'HEAD')

  return (
    <Modal
      title="Create branch"
      description={
        <>
          Starts at <span className="mono text-text">{from}</span>.
        </>
      }
      onClose={onClose}
    >
      <form
        onSubmit={submit(() =>
          run(
            'branch',
            { name: name.trim(), startPoint: d.startPoint ?? '', checkout },
            { ok: `Created ${name.trim()}`, fail: 'Could not create branch' },
          ),
        )}
      >
        <label className="label" htmlFor="branch-name">
          Branch name
        </label>
        <input
          id="branch-name"
          className="field mono"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="feature/my-change"
          autoFocus
          autoComplete="off"
          spellCheck={false}
        />
        <label className="check mt-3">
          <input type="checkbox" checked={checkout} onChange={(e) => setCheckout(e.target.checked)} />
          Switch to the new branch
        </label>
        <Buttons confirm="Create branch" pending={pending} disabled={!name.trim()} onCancel={onClose} />
      </form>
    </Modal>
  )
}

function TagDialog({ d, onClose }: { d: Extract<DialogState, { type: 'tag' }>; onClose: () => void }) {
  const { run } = useRepo()
  const [name, setName] = useState('')
  const { pending, submit } = useSubmit(onClose)
  return (
    <Modal
      title="Create tag"
      description={
        <>
          Tags <span className="mono text-text">{d.label}</span>.
        </>
      }
      onClose={onClose}
    >
      <form
        onSubmit={submit(() =>
          run(
            'tag',
            { name: name.trim(), ref: d.rev },
            { ok: `Created tag ${name.trim()}`, fail: 'Could not create tag' },
          ),
        )}
      >
        <label className="label" htmlFor="tag-name">
          Tag name
        </label>
        <input
          id="tag-name"
          className="field mono"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="v1.0.0"
          autoFocus
          autoComplete="off"
          spellCheck={false}
        />
        <Buttons confirm="Create tag" pending={pending} disabled={!name.trim()} onCancel={onClose} />
      </form>
    </Modal>
  )
}

function StashDialog({ onClose }: { onClose: () => void }) {
  const { run } = useRepo()
  const status = useStatus()
  const [message, setMessage] = useState('')
  const hasUntracked = status?.files.some((f) => f.unstaged === 'untracked') ?? false
  const [untracked, setUntracked] = useState(hasUntracked)
  const { pending, submit } = useSubmit(onClose)
  const nothing = (status?.files.length ?? 0) === 0

  return (
    <Modal
      title="Stash changes"
      description={
        nothing
          ? 'There are no uncommitted changes to stash.'
          : 'Saves your uncommitted changes and returns the working copy to the last commit.'
      }
      onClose={onClose}
    >
      <form
        onSubmit={submit(() =>
          run('stash', { message, includeUntracked: untracked }, { ok: 'Stashed changes', fail: 'Could not stash' }),
        )}
      >
        <label className="label" htmlFor="stash-message">
          Description (optional)
        </label>
        <input
          id="stash-message"
          className="field"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder="What is in this stash?"
          autoFocus
          autoComplete="off"
        />
        <label className="check mt-3">
          <input type="checkbox" checked={untracked} onChange={(e) => setUntracked(e.target.checked)} />
          Include untracked files
        </label>
        <Buttons confirm="Stash" pending={pending} disabled={nothing} onCancel={onClose} />
      </form>
    </Modal>
  )
}

/** Adds a remote, or edits the one given. */
function RemoteDialog({ d, onClose }: { d: Extract<DialogState, { type: 'remote' }>; onClose: () => void }) {
  const { run } = useRepo()
  const { fetchRemote } = useActions()
  const refs = useRefs()
  const { remote } = d
  const [name, setName] = useState(remote?.name ?? (refs?.remotes.length === 0 ? 'origin' : ''))
  const [url, setUrl] = useState(remote?.configUrl ?? '')
  const [fetch, setFetch] = useState(true)
  const { pending, submit } = useSubmit(onClose)

  const newName = name.trim()
  const newUrl = url.trim()
  const renamed = newName !== remote?.name
  const moved = newUrl !== remote?.configUrl

  const add = async () => {
    const ok = await run(
      'remote-add',
      { name: newName, url: newUrl },
      { ok: `Added remote ${newName}`, fail: 'Could not add remote' },
    )
    // Not waited for: the status bar shows its progress.
    if (ok && fetch) void fetchRemote(newName)
    return ok
  }

  const edit = (from: string) => {
    // Only what changed is sent: the URL shown may lack its credentials.
    const body: ActionBodies['remote-edit'] = { name: from }
    if (renamed) body.newName = newName
    if (moved) body.url = newUrl
    return run('remote-edit', body, { ok: `Updated remote ${newName}`, fail: 'Could not update remote' })
  }

  return (
    <Modal title={remote ? `Edit remote ${remote.name}` : 'Add remote'} onClose={onClose}>
      <form onSubmit={submit(() => (remote ? edit(remote.name) : add()))}>
        <label className="label" htmlFor="remote-name">
          Name
        </label>
        <input
          id="remote-name"
          className="field mono"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="upstream"
          autoFocus
          autoComplete="off"
          spellCheck={false}
        />
        <label className="label mt-3" htmlFor="remote-url">
          URL
        </label>
        <input
          id="remote-url"
          className="field mono"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="git@example.com:team/project.git"
          autoComplete="off"
          spellCheck={false}
          aria-describedby={remote?.hasCredentials || remote?.pushUrl ? 'remote-url-notes' : undefined}
        />
        {remote && (remote.hasCredentials || remote.pushUrl) && (
          <div id="remote-url-notes" className="mt-2 flex flex-col gap-1 text-small text-muted">
            {remote.hasCredentials && (
              <span>
                The saved URL has credentials, which are not shown. They are kept unless you change the URL; to keep
                them then, type them in again.
              </span>
            )}
            {remote.pushUrl && (
              <span>
                Pushes go to a separate URL, <span className="mono text-label text-text">{remote.pushUrl}</span>, which
                stays as it is.
              </span>
            )}
          </div>
        )}
        {!remote && (
          <label className="check mt-3">
            <input type="checkbox" checked={fetch} onChange={(e) => setFetch(e.target.checked)} />
            Fetch its branches now
          </label>
        )}
        <Buttons
          confirm={remote ? 'Save' : 'Add remote'}
          pending={pending}
          disabled={!newName || (moved && !newUrl) || (!renamed && !moved)}
          onCancel={onClose}
        />
      </form>
    </Modal>
  )
}

const resetModes = [
  { mode: 'soft', label: 'Soft', text: 'Move the branch only. Undone commits stay staged.' },
  { mode: 'mixed', label: 'Mixed', text: 'Move the branch and unstage. Changes stay in your files.' },
  { mode: 'hard', label: 'Hard', text: 'Move the branch and discard all uncommitted changes.' },
] as const

function ResetDialog({ d, onClose }: { d: Extract<DialogState, { type: 'reset' }>; onClose: () => void }) {
  const { run } = useRepo()
  const status = useStatus()
  const [mode, setMode] = useState<(typeof resetModes)[number]['mode']>('mixed')
  const { pending, submit } = useSubmit(onClose)
  const branch = status?.branch || 'HEAD'

  return (
    <Modal
      title={`Reset ${branch} to ${shortHash(d.hash)}?`}
      description={<>Points the branch at “{d.subject}”. Commits after it leave the branch.</>}
      onClose={onClose}
    >
      <form
        onSubmit={submit(() =>
          run(
            'reset',
            { ref: d.hash, mode },
            { ok: `Reset ${branch} to ${shortHash(d.hash)}`, fail: 'Reset failed' },
          ),
        )}
      >
        <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
          <legend className="label">Mode</legend>
          {resetModes.map((m) => (
            <label key={m.mode} className="flex cursor-pointer gap-3 rounded-lg p-2.5 hover:bg-hover">
              <input
                type="radio"
                name="reset-mode"
                className="mt-0.5 accent-(--text)"
                checked={mode === m.mode}
                onChange={() => setMode(m.mode)}
              />
              <span>
                <span className="block font-medium">{m.label}</span>
                <span className="block text-small text-muted">{m.text}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <Buttons
          confirm={mode === 'hard' ? 'Reset and discard' : 'Reset'}
          danger={mode === 'hard'}
          pending={pending}
          onCancel={onClose}
        />
      </form>
    </Modal>
  )
}

function ConfirmDialog({ d, onClose }: { d: Extract<DialogState, { type: 'confirm' }>; onClose: () => void }) {
  const { pending, submit } = useSubmit(onClose)
  return (
    <Modal title={d.title} description={d.body} onClose={onClose}>
      <form
        onSubmit={submit(async () => {
          await d.action()
        })}
      >
        <Buttons confirm={d.confirm} danger={d.danger} pending={pending} onCancel={onClose} />
      </form>
    </Modal>
  )
}

/** Renders whichever dialog the repository context has open. */
export function Dialogs() {
  const { dialog, closeDialog } = useRepo()
  if (!dialog) return null
  switch (dialog.type) {
    case 'branch':
      return <BranchDialog d={dialog} onClose={closeDialog} />
    case 'tag':
      return <TagDialog d={dialog} onClose={closeDialog} />
    case 'stash':
      return <StashDialog onClose={closeDialog} />
    case 'remote':
      return <RemoteDialog d={dialog} onClose={closeDialog} />
    case 'reset':
      return <ResetDialog d={dialog} onClose={closeDialog} />
    case 'confirm':
      return <ConfirmDialog d={dialog} onClose={closeDialog} />
    case 'open-repo':
      return (
        <Modal title="Open repository" onClose={closeDialog}>
          <OpenRepoForm onOpened={closeDialog} />
        </Modal>
      )
  }
}
