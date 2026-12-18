import { ContextMenu, DropdownMenu } from 'radix-ui'
import type { ReactElement, ReactNode } from 'react'
import { Icon, type IconName } from './Icon'

/** One row of a menu, written once and shown as a dropdown or context menu. */
export type MenuEntry =
  | {
      label: string
      icon?: IconName
      onSelect: () => void
      danger?: boolean
      disabled?: boolean
      /** Shown checked or unchecked; omit for a plain item. */
      checked?: boolean
      /** With checked: one choice of several, so picking it closes the menu. */
      radio?: boolean
      hint?: ReactNode
    }
  | { heading: string }
  | 'separator'
  | false
  | null
  | undefined

function entryBody(e: Extract<MenuEntry, { label: string }>) {
  return (
    <>
      {e.checked !== undefined ? (
        <span className="grid w-4 place-items-center">{e.checked && <Icon name="check" size={14} />}</span>
      ) : (
        e.icon && <Icon name={e.icon} />
      )}
      <span className="grow">{e.label}</span>
      {e.hint && <span className="ml-auto pl-4 text-small text-muted">{e.hint}</span>}
    </>
  )
}

function renderEntries(entries: MenuEntry[], M: typeof ContextMenu | typeof DropdownMenu) {
  return entries.map((e, i) => {
    if (!e) return null
    if (e === 'separator') return <M.Separator key={i} className="msep" />
    if ('heading' in e) {
      return (
        <M.Label key={i} className="mlabel">
          {e.heading}
        </M.Label>
      )
    }
    return (
      <M.Item
        key={i}
        className={`mi${e.danger ? ' danger' : ''}`}
        disabled={e.disabled}
        onSelect={(ev) => {
          // Checkable items keep the menu open so several can be toggled.
          if (e.checked !== undefined && !e.radio) ev.preventDefault()
          e.onSelect()
        }}
      >
        {entryBody(e)}
      </M.Item>
    )
  })
}

/** Wraps children so a right-click opens the given menu. */
export function WithContextMenu({ entries, children }: { entries: () => MenuEntry[]; children: ReactElement }) {
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content className="menu">
          <LazyEntries entries={entries} menu={ContextMenu} />
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  )
}

// Content only mounts while the menu is open, so entries are built on demand
// rather than for every row on every render.
function LazyEntries({ entries, menu }: { entries: () => MenuEntry[]; menu: typeof ContextMenu | typeof DropdownMenu }) {
  return <>{renderEntries(entries(), menu)}</>
}

export function Dropdown({
  trigger,
  entries,
  align = 'start',
}: {
  trigger: ReactElement
  entries: () => MenuEntry[]
  align?: 'start' | 'end'
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" align={align} sideOffset={6}>
          <LazyEntries entries={entries} menu={DropdownMenu} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

export { renderEntries }
