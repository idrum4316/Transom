import { useMemo, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import type { ActionBodies } from './api/actions'
import type { Branch, FileDiff, FileStatus, Remote, Stash } from './api/types'
import type { Compared } from './lib/compare'
import { plural, shortHash } from './lib/format'
import { canDiscard } from './lib/submodule'
import { useStatus } from './queries'
import { useRepo, useRepoLinks } from './repo'
import { toast } from './state/toast'

const Code = ({ children }: { children: string }) => <span className="mono text-text">{children}</span>

/**
 * How every git operation the interface offers is run, in one place so the
 * toolbar, the menus and the command palette behave the same. Destructive
 * operations ask first. When each is available, and what it is called, is
 * decided in commands.ts.
 */
export function useActions() {
  const { run, openDialog } = useRepo()
  const status = useStatus()
  const links = useRepoLinks()
  const navigate = useNavigate()

  return useMemo(() => {
    const branch = status?.branch ?? ''
    const target = branch || 'HEAD'

    /** Asks, then discards the unstaged changes to files. note follows what is discarded, in the dialog. */
    const discard = (files: FileStatus[], note?: string) => {
      if (files.length === 0) return
      const paths = files.map((f) => f.path)
      // Untracked files, and files added with git add -N (whose unstaged
      // change is "added"), have no staged version to go back to: they are deleted.
      const fresh = files.filter((f) => f.unstaged === 'untracked' || f.unstaged === 'added').length
      // A submodule checks out the commit recorded for it again; the
      // server refuses when that would leave a commit or a change behind.
      const subs = files.filter((f) => f.submodule).length
      const tracked = files.length - fresh - subs
      const word = files.some((f) => f.unstaged === 'added') ? 'new' : 'untracked'
      let body: ReactNode
      if (files.length === 1 && subs) {
        body =
          files[0].unstaged === 'deleted' ? (
            <>
              The folder <Code>{paths[0]}</Code> comes back empty, as a fresh clone has it. Run{' '}
              <Code>git submodule update</Code> to check it out again.
            </>
          ) : (
            <>
              <Code>{paths[0]}</Code> goes back to the commit recorded for it, checked out without a branch. Its
              branches stay as they are, and so do changes to its own files.
            </>
          )
      } else if (files.length === 1) {
        body = (
          <>
            <Code>{paths[0]}</Code>{' '}
            {fresh ? `is ${word} and will be deleted.` : 'goes back to its last staged version.'}
          </>
        )
      } else {
        const parts = [
          tracked > 0 && `${plural(tracked, 'file goes', 'files go')} back to the last staged version`,
          fresh > 0 && `${plural(fresh, `${word} file is`, `${word} files are`)} deleted`,
          subs > 0 && `${plural(subs, 'submodule goes', 'submodules go')} back to the recorded commit`,
        ].filter(Boolean)
        body = `${parts.join(', and ')}.`
      }
      const lost = tracked + fresh > 0
      openDialog({
        type: 'confirm',
        title:
          files.length > 1
            ? `Discard changes to ${files.length} files?`
            : subs
              ? 'Discard changes to this submodule?'
              : 'Discard changes to this file?',
        body: (
          <>
            {body}
            {note && ` ${note}`}
            {lost && ' This cannot be undone.'}
          </>
        ),
        confirm: fresh === files.length ? 'Delete' : 'Discard',
        danger: lost,
        action: () => run('discard', { paths }, { fail: 'Could not discard changes' }),
      })
    }

    return {
      fetch: () => run('fetch', {}, { ok: 'Fetched from all remotes', fail: 'Fetch failed' }),

      fetchRemote: (name: string) =>
        run('fetch', { remote: name }, { ok: `Fetched from ${name}`, fail: `Fetching from ${name} failed` }),

      addRemote: () => openDialog({ type: 'remote' }),

      editRemote: (remote: Remote) => openDialog({ type: 'remote', remote }),

      removeRemote: (remote: Remote) =>
        openDialog({
          type: 'confirm',
          title: `Remove remote ${remote.name}?`,
          body: (
            <>
              Its remote-tracking branches go from this repository, and local branches that track them lose their
              upstream. Nothing is deleted on <Code>{remote.url}</Code>.
            </>
          ),
          confirm: 'Remove remote',
          danger: true,
          action: () =>
            run(
              'remote-remove',
              { name: remote.name },
              { ok: `Removed remote ${remote.name}`, fail: 'Could not remove remote' },
            ),
        }),

      pull: (mode: '' | 'rebase' | 'ff-only' = '') =>
        run('pull', { mode }, { ok: 'Pulled', showOutput: true, fail: 'Pull failed' }),

      push: () => run('push', {}, { ok: `Pushed ${target}`, fail: 'Push failed' }),

      forcePush: () =>
        openDialog({
          type: 'confirm',
          title: 'Force push?',
          body: (
            <>
              This overwrites <Code>{target}</Code> on the remote with your local branch. Commits that exist only
              on the remote are discarded, unless someone pushed since your last fetch — then the push is refused.
            </>
          ),
          confirm: 'Force push',
          danger: true,
          action: () => run('push', { force: true }, { ok: `Force pushed ${target}`, fail: 'Push failed' }),
        }),

      checkoutBranch: (name: string) =>
        run('checkout', { ref: name, kind: 'branch' }, { ok: `Switched to ${name}`, fail: 'Checkout failed' }),

      checkoutRemote: (name: string) =>
        run('checkout', { ref: name, kind: 'remote' }, { ok: `Checked out ${name}`, fail: 'Checkout failed' }),

      checkoutCommit: (rev: string, label = shortHash(rev)) =>
        run(
          'checkout',
          { ref: rev, kind: 'commit' },
          { ok: `HEAD detached at ${label}`, fail: 'Checkout failed' },
        ),

      createBranch: (startPoint?: string, startLabel?: string) =>
        openDialog({ type: 'branch', startPoint, startLabel }),

      createTag: (rev: string, label: string) => openDialog({ type: 'tag', rev, label }),

      deleteBranch: (b: Branch) =>
        openDialog({
          type: 'confirm',
          title: `Delete branch ${b.name}?`,
          body: b.merged ? (
            <>
              <Code>{b.name}</Code> is merged, so its commits stay reachable.
            </>
          ) : (
            <>
              <Code>{b.name}</Code> has commits that are not merged into the default branch. Unless another
              branch or a remote has them, they become unreachable.
            </>
          ),
          confirm: 'Delete branch',
          danger: true,
          action: () =>
            run(
              'branch-delete',
              { name: b.name, force: !b.merged },
              { ok: `Deleted ${b.name}`, fail: 'Could not delete branch' },
            ),
        }),

      deleteTag: (name: string) =>
        openDialog({
          type: 'confirm',
          title: `Delete tag ${name}?`,
          body: 'The tag is removed from this repository only. Remotes keep their copy.',
          confirm: 'Delete tag',
          danger: true,
          action: () => run('tag-delete', { name }, { ok: `Deleted tag ${name}`, fail: 'Could not delete tag' }),
        }),

      merge: (ref: string) =>
        run('merge', { ref }, { ok: `Merged ${ref} into ${target}`, fail: `Merging ${ref} stopped` }),

      rebase: (ref: string) =>
        run('rebase', { ref }, { ok: `Rebased ${target} onto ${ref}`, fail: `Rebase onto ${ref} stopped` }),

      cherryPick: (hash: string, subject: string) =>
        openDialog({
          type: 'confirm',
          title: `Cherry-pick ${shortHash(hash)}?`,
          body: (
            <>
              Applies “{subject}” as a new commit on <Code>{target}</Code>.
            </>
          ),
          confirm: 'Cherry-pick',
          action: () =>
            run(
              'cherry-pick',
              { ref: hash },
              { ok: `Cherry-picked ${shortHash(hash)}`, fail: 'Cherry-pick stopped' },
            ),
        }),

      revert: (hash: string, subject: string) =>
        openDialog({
          type: 'confirm',
          title: `Revert ${shortHash(hash)}?`,
          body: (
            <>
              Adds a new commit on <Code>{target}</Code> that undoes “{subject}”. History is not rewritten.
            </>
          ),
          confirm: 'Revert',
          action: () => run('revert', { ref: hash }, { ok: `Reverted ${shortHash(hash)}`, fail: 'Revert stopped' }),
        }),

      reset: (hash: string, subject: string) => openDialog({ type: 'reset', hash, subject }),

      stash: () => openDialog({ type: 'stash' }),

      stashApply: (s: Stash) =>
        run('stash-apply', { index: s.index }, { ok: 'Applied stash', fail: 'Could not apply stash' }),

      stashPop: (s: Stash) =>
        run('stash-pop', { index: s.index }, { ok: 'Popped stash', fail: 'Could not pop stash' }),

      stashDrop: (s: Stash) =>
        openDialog({
          type: 'confirm',
          title: 'Drop this stash?',
          body: <>“{s.message}” is deleted for good. Its changes are not applied.</>,
          confirm: 'Drop stash',
          danger: true,
          action: () => run('stash-drop', { index: s.index }, { ok: 'Dropped stash', fail: 'Could not drop stash' }),
        }),

      stage: (paths: string[]) => run('stage', { paths }, { fail: 'Could not stage' }),
      stageAll: () => run('stage', { all: true }, { fail: 'Could not stage' }),
      unstage: (paths: string[]) => run('unstage', { paths }, { fail: 'Could not unstage' }),
      unstageAll: () => run('unstage', { all: true }, { fail: 'Could not unstage' }),
      stageLines: (body: ActionBodies['stage-lines']) => run('stage-lines', body, { fail: 'Could not stage' }),
      unstageLines: (body: ActionBodies['unstage-lines']) =>
        run('unstage-lines', body, { fail: 'Could not unstage' }),

      /**
       * Asks, then discards changed lines of a file's unstaged diff. hunk
       * says they are one whole hunk, for the wording. after runs once they
       * are gone, while the dialog still shows its spinner: it reloads the
       * diff, so that no lines are picked from the old one meanwhile.
       */
      discardLines: (
        diff: FileDiff,
        lines: { old: number[]; new: number[] },
        { hunk, after }: { hunk: boolean; after?: () => Promise<unknown> },
      ) => {
        const count = lines.old.length + lines.new.length
        const path = <Code>{diff.path}</Code>
        // A new file has no staged version to go back to: lines discarded
        // are removed from it, and with all of them, the file goes.
        const added = diff.status === 'added'
        const deletes = added && count === diff.additions + diff.deletions
        const what = hunk ? 'This hunk' : count === 1 ? 'This line' : 'These lines'
        const body = deletes ? (
          <>Every line of {path} is new, so discarding them deletes the file.</>
        ) : added ? (
          <>
            {what} {count === 1 || hunk ? 'is' : 'are'} removed from {path}.
          </>
        ) : count === 1 || hunk ? (
          <>
            {what} of {path} goes back to its last staged version.
          </>
        ) : (
          <>
            {what} of {path} go back to their last staged version.
          </>
        )
        openDialog({
          type: 'confirm',
          title: deletes ? 'Delete this file?' : hunk ? 'Discard this hunk?' : `Discard ${plural(count, 'line')}?`,
          body: <>{body} This cannot be undone.</>,
          confirm: deletes ? 'Delete file' : 'Discard',
          danger: true,
          action: async () => {
            const body = { path: diff.path, version: diff.version ?? '', ...lines }
            if (await run('discard-lines', body, { fail: 'Could not discard' })) await after?.()
          },
        })
      },

      discard: (files: FileStatus[]) => discard(files),

      /**
       * Asks, then discards every unstaged change in files, the working
       * copy's status, that can be discarded whole (see canDiscard). Only
       * those the dialog counted go, not any that show up while it is open.
       */
      discardAll: (files: FileStatus[]) => {
        const conflicts = files.filter((f) => f.conflict).length
        discard(
          files.filter(canDiscard),
          conflicts === 0
            ? undefined
            : conflicts === 1
              ? 'The file with conflicts stays as it is.'
              : `The ${conflicts} files with conflicts stay as they are.`,
        )
      },

      commit: (message: string, amend: boolean) =>
        run('commit', { message, amend }, { ok: amend ? 'Amended commit' : 'Committed', fail: 'Commit failed' }),

      resolve: (action: 'continue' | 'abort', state: string) =>
        run(action, undefined, {
          ok: action === 'abort' ? `Aborted ${state}` : `Continued ${state}`,
          fail: `Could not ${action} the ${state}`,
        }),

      /** Opens the compare screen, for the user to choose the two sides unless given. */
      compare: (compared?: Compared) => navigate(links.compare(compared)),

      copy: async (text: string, what: string) => {
        try {
          await navigator.clipboard.writeText(text)
          toast.success(`Copied ${what}`)
        } catch {
          // Clipboard access needs a secure context; plain http on a LAN
          // address does not qualify.
          toast.error('Could not copy', `The browser blocked clipboard access. ${what}: ${text}`)
        }
      },
    }
  }, [run, openDialog, status?.branch, links, navigate])
}

export type Actions = ReturnType<typeof useActions>
