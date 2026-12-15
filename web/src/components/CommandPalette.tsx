import { Dialog, VisuallyHidden } from 'radix-ui'
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useHeadColor } from '../lanes'
import { tint } from '../lib/colors'
import { modKey } from '../lib/platform'
import { useRepo } from '../repo'
import { Icon } from './Icon'
import { CHECKOUT_BRANCH, useBranchItems, useCommandItems, useCommitItems, type Group, type Item } from './palette/items'

const modes: { prefix: string; label: string; group: Group }[] = [
  { prefix: '>', label: 'commands', group: 'Commands' },
  { prefix: '@', label: 'branches', group: 'Branches' },
  { prefix: '#', label: 'commits', group: 'Commits' },
]

const LIMITS: Record<Group, number> = { Branches: 4, Commands: 6, Commits: 5 }

/** Lower is better; -1 means no match. Prefix and word-start matches rank first. */
function score(text: string, query: string): number {
  if (!query) return 0
  const i = text.toLowerCase().indexOf(query.toLowerCase())
  if (i < 0) return -1
  if (i === 0) return 0
  return /[\s/._-]/.test(text[i - 1]) ? 1 : 2
}

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const t = window.setTimeout(() => setDebounced(value), ms)
    return () => window.clearTimeout(t)
  }, [value, ms])
  return debounced
}

export function CommandPalette() {
  const { palette, closePalette } = useRepo()
  return (
    <Dialog.Root open={palette.open} onOpenChange={(open) => !open && closePalette()}>
      <Dialog.Portal>
        <Dialog.Overlay className="scrim" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-24 left-1/2 z-[41] w-[min(680px,calc(100vw-32px))] -translate-x-1/2 overflow-hidden rounded-[14px] border border-line bg-panel2 shadow-(--shadow) outline-none"
        >
          <VisuallyHidden.Root>
            <Dialog.Title>Command palette</Dialog.Title>
          </VisuallyHidden.Root>
          <PaletteBody initial={palette.prefix} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function PaletteBody({ initial }: { initial: string }) {
  const { closePalette } = useRepo()
  const headColor = useHeadColor()

  const [input, setInput] = useState(initial)
  const mode = modes.find((m) => input.startsWith(m.prefix))
  const query = (mode ? input.slice(1) : input).trim()
  const searchText = useDebounced(query, 160)

  // One source per group, in the order they are listed.
  const branches = useBranchItems()
  const commands = useCommandItems(setInput)
  const commits = useCommitItems(query, searchText, !mode || mode.group === 'Commits')
  const { fromServer } = commits
  const items = useMemo(() => [...branches, ...commands, ...commits.items], [branches, commands, commits.items])

  // Filter, rank within each group, and cap groups unless a mode narrows to one.
  const visible = useMemo(() => {
    const out: Item[] = []
    for (const group of ['Branches', 'Commands', 'Commits'] as const) {
      if (mode && mode.group !== group) continue
      // Server results already match on author, hash or path; keep them all.
      const ranked = items
        .filter((it) => it.group === group)
        .map((it, order) => ({ it, s: group === 'Commits' && fromServer ? 0 : score(it.text, query), order }))
        .filter((x) => x.s >= 0)
        .sort((a, b) => a.s - b.s || a.order - b.order)
      const limit = mode ? 50 : query ? LIMITS[group] : group === 'Commits' ? 0 : LIMITS[group]
      out.push(...ranked.slice(0, limit).map((x) => x.it))
    }
    return out
  }, [items, mode, query, fromServer])

  // The active row belongs to one query; typing starts again from the top.
  const [activeRow, setActiveRow] = useState({ input, index: 0 })
  const setActive = (index: number) => setActiveRow({ input, index })
  const current = Math.min(activeRow.input === input ? activeRow.index : 0, visible.length - 1)
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [current])

  function run(item: Item, newTab: boolean) {
    // "Checkout branch…" only switches mode; everything else is done.
    if (item.id !== CHECKOUT_BRANCH) closePalette()
    item.run({ newTab })
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive(visible.length ? (current + 1) % visible.length : 0)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive(visible.length ? (current - 1 + visible.length) % visible.length : 0)
    } else if (e.key === 'Enter' && visible[current]) {
      e.preventDefault()
      run(visible[current], e.metaKey || e.ctrlKey)
    }
  }

  return (
    <>
      <div className="flex h-[60px] items-center gap-3 border-b border-line px-[18px]">
        <Icon name="search" size={18} className="text-muted" />
        <input
          role="combobox"
          aria-label="Command or search"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={visible[current] ? `palette-${current}` : undefined}
          autoFocus
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Search branches, commands and commits"
          autoComplete="off"
          spellCheck={false}
          className="min-w-0 flex-1 border-0 bg-transparent text-heading text-text outline-0 placeholder:text-muted"
          style={{ caretColor: headColor }}
        />
        <span className="hidden gap-1.5 sm:inline-flex">
          {modes.map((m) => (
            <button
              key={m.prefix}
              className="kbd px-2"
              style={mode === m ? { color: 'var(--text)' } : undefined}
              aria-pressed={mode === m}
              onClick={() => setInput(mode === m ? query : m.prefix + query)}
            >
              {m.prefix} {m.label}
            </button>
          ))}
        </span>
      </div>

      <div ref={listRef} id="palette-list" role="listbox" className="max-h-[min(56vh,480px)] overflow-y-auto px-2 pt-1 pb-2">
        {visible.length === 0 && (
          <p className="m-0 px-3 py-6 text-center text-body text-muted">
            {commits.searching ? 'Searching…' : 'Nothing matches.'}
          </p>
        )}
        {visible.map((item, i) => (
          <div key={item.id}>
            {(i === 0 || visible[i - 1].group !== item.group) && <p className="pg">{item.group}</p>}
            <div
              id={`palette-${i}`}
              role="option"
              aria-selected={i === current}
              className="pr"
              style={i === current ? { background: tint(item.color ?? headColor, 14) } : undefined}
              onMouseMove={() => i !== current && setActive(i)}
              onClick={(e) => run(item, e.metaKey || e.ctrlKey)}
            >
              {item.render(query)}
              <span className="ml-auto inline-flex flex-none items-center gap-2 pl-2">
                {item.trailing}
                {i === current && item.verb && (
                  <span className="inline-flex items-center gap-1 text-small text-muted">
                    {item.verb}
                    <span className="kbd">↵</span>
                  </span>
                )}
              </span>
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-4 border-t border-line px-[18px] py-2.5 text-small text-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="kbd">↑</span>
          <span className="kbd">↓</span>Navigate
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="kbd">↵</span>Open
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="kbd">{modKey}</span>
          <span className="kbd">↵</span>Open in new tab
        </span>
        <button className="ml-auto inline-flex min-h-7 items-center gap-1.5 hover:text-text" onClick={closePalette}>
          <span className="kbd">esc</span>Close
        </button>
      </div>
    </>
  )
}
