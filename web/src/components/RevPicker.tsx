import { Popover } from 'radix-ui'
import { useId, useMemo, useState, type KeyboardEvent } from 'react'
import { revFor, revName } from '../lib/compare'
import { graphRefs, type GraphRef } from '../lib/followed'
import { useRefs } from '../queries'
import { Icon, type IconName } from './Icon'

/** Refs listed at once; typing narrows them down. */
const SHOWN = 50

const icons: Record<GraphRef['kind'], IconName> = { branch: 'branch', remote: 'cloud', tag: 'tag' }

/**
 * A button that picks a revision: a branch, remote branch or tag from a list
 * that typing filters, or whatever else is typed, such as a hash or main~3.
 */
export function RevPicker({
  label,
  rev,
  onPick,
}: {
  label: string
  rev: string | undefined
  onPick: (rev: string) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button className="tb min-w-0" aria-label={`${label}: ${rev ? revName(rev) : 'not chosen'}`}>
          <span className="text-small text-muted">{label}</span>
          <span className={`max-w-[240px] truncate ${rev ? 'mono text-label' : 'text-small text-muted'}`} title={rev}>
            {rev ? revName(rev) : 'Choose…'}
          </span>
          <Icon name="chevron-down" className="text-muted" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className="menu w-[340px]" align="start" sideOffset={6} aria-label={label}>
          <Choices
            label={label}
            rev={rev}
            onPick={(r) => {
              setOpen(false)
              onPick(r)
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

interface Choice {
  rev: string
  name: string
  icon: IconName
}

// Mounted only while open, so each opening starts with an empty filter.
function Choices({ label, rev, onPick }: { label: string; rev?: string; onPick: (rev: string) => void }) {
  const refs = useRefs()
  const listId = useId()
  const [text, setText] = useState('')
  const [active, setActive] = useState(0)

  const typed = text.trim()
  const choices = useMemo(() => {
    const q = typed.toLowerCase()
    const all = refs ? [...graphRefs(refs).values()] : []
    const list = all
      .filter((r) => r.name.toLowerCase().includes(q))
      // The name typed in full comes first, whatever else contains it.
      .sort((a, b) => Number(b.name === typed) - Number(a.name === typed))
      .slice(0, SHOWN)
      .map((r): Choice => ({ rev: r.ref, name: r.name, icon: icons[r.kind] }))
    // Anything that is not a ref's name goes to git as it is.
    if (typed && revFor(typed, refs) === typed) list.push({ rev: typed, name: typed, icon: 'commit' })
    return list
  }, [refs, typed])

  function onKeyDown(e: KeyboardEvent) {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (step !== 0 && choices.length > 0) {
      e.preventDefault()
      const next = (active + step + choices.length) % choices.length
      setActive(next)
      document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter' && choices[active]) {
      e.preventDefault()
      onPick(choices[active].rev)
    }
  }

  return (
    <>
      <input
        className="field mono sticky top-0 z-1 mb-1"
        role="combobox"
        aria-label={`${label}: branch, tag or commit`}
        aria-expanded
        aria-controls={listId}
        aria-activedescendant={choices[active] ? `${listId}-${active}` : undefined}
        placeholder="Branch, tag or commit"
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setActive(0)
        }}
        onKeyDown={onKeyDown}
        autoFocus
        autoComplete="off"
        spellCheck={false}
      />
      <div role="listbox" id={listId} aria-label={label}>
        {choices.map((c, i) => (
          <div
            key={`${c.icon} ${c.rev}`}
            id={`${listId}-${i}`}
            className="mi"
            role="option"
            aria-selected={c.rev === rev}
            data-highlighted={i === active || undefined}
            onMouseMove={() => setActive(i)}
            onClick={() => onPick(c.rev)}
          >
            <Icon name={c.icon} />
            <span className="grow mono text-small" title={c.name}>
              {c.name}
            </span>
            {c.rev === rev && <Icon name="check" size={14} className="ml-auto" />}
            {c.icon === 'commit' && <span className="ml-auto text-small text-muted">use as typed</span>}
          </div>
        ))}
        {choices.length === 0 && <p className="m-0 px-2.5 py-2 text-small text-muted">Nothing to choose from yet.</p>}
      </div>
    </>
  )
}
