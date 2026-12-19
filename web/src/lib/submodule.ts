import type { FileStatus, Submodule } from '../api/types'

/** Git's own words for each way a submodule's work tree can differ, as git status prints them. */
const CHANGES = [
  ['commit', 'new commits'],
  ['modified', 'modified content'],
  ['untracked', 'untracked content'],
] as const

/** Whether a changed path is a repository rather than a file: a submodule, or a nested repository. */
export function isRepo(file: FileStatus): boolean {
  return !!(file.submodule || file.nested)
}

/**
 * The chip for a submodule or nested repository on one side of the working
 * copy: a short label and a fuller title. Undefined for a file, and where
 * the plain "new" or "deleted" chip says it already.
 */
export function repoChange(file: FileStatus, staged: boolean): { label: string; title: string } | undefined {
  if (file.nested) {
    return { label: 'repository', title: 'A git repository of its own inside this one, not a submodule' }
  }
  const sub = file.submodule
  const kind = staged ? file.staged : file.unstaged
  if (!sub || kind === 'added' || kind === 'deleted') return undefined
  // The index records only the commit: a staged change is always a new one.
  const changes = staged ? ['new commits'] : CHANGES.filter(([flag]) => sub[flag]).map(([, words]) => words)
  if (changes.length === 0) return undefined
  return { label: changes[0], title: `Submodule with ${changes.join(', ')}` }
}

/**
 * Whether a row of the working copy can be staged (or unstaged) and
 * discarded as a whole. A nested repository cannot. Nor can a submodule
 * whose only changes are to its own files: those are committed in the
 * submodule, and staging it here records nothing.
 */
export function wholeChange(file: FileStatus, staged: boolean): boolean {
  if (staged || file.conflict) return true
  if (file.nested) return false
  return !(file.submodule && file.unstaged === 'modified' && !file.submodule.commit)
}

/**
 * The unstaged changes that discarding all of them takes back: every one
 * that can be discarded whole, but for conflicts. Git refuses to restore a
 * conflicted file until it is resolved, and refuses the rest along with it.
 */
export function discardable(files: FileStatus[]): FileStatus[] {
  return files.filter((f) => f.unstaged && !f.conflict && wholeChange(f, false))
}

/** One thing the sidebar says of a submodule: words, or the commit checked out beside the one recorded. */
export type SubmoduleNote = string | { head: string; recorded: string }

/**
 * What the sidebar says of a submodule beside its path, most pressing
 * first. Nothing when it is at its recorded commit with nothing changed
 * inside.
 */
export function submoduleNotes(s: Submodule): SubmoduleNote[] {
  const notes: SubmoduleNote[] = []
  if (s.conflict) notes.push('conflict')
  if (!s.head) notes.push('not checked out')
  else if (s.recorded && s.head !== s.recorded) notes.push({ head: s.head, recorded: s.recorded })
  if (s.modified) notes.push('modified content')
  if (s.untracked) notes.push('untracked content')
  if (!s.registered) notes.push('not registered')
  return notes
}
