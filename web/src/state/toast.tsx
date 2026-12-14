import { useSyncExternalStore } from 'react'
import { Icon } from '../components/Icon'

interface ToastItem {
  id: number
  kind: 'success' | 'error'
  title: string
  detail?: string
}

let items: ToastItem[] = []
let nextId = 1
const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((l) => l())
}

function dismiss(id: number) {
  items = items.filter((t) => t.id !== id)
  emit()
}

function show(kind: ToastItem['kind'], title: string, detail?: string) {
  const id = nextId++
  items = [...items.slice(-3), { id, kind, title, detail: detail?.trim() || undefined }]
  emit()
  // Errors stay longer: they usually carry git's explanation.
  window.setTimeout(() => dismiss(id), kind === 'error' ? 12_000 : 4_500)
}

export const toast = {
  success: (title: string, detail?: string) => show('success', title, detail),
  error: (title: string, detail?: string) => show('error', title, detail),
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function Toaster() {
  const list = useSyncExternalStore(subscribe, () => items)
  return (
    <div className="fixed right-4 bottom-11 z-[60] flex flex-col gap-2" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className="toast" role={t.kind === 'error' ? 'alert' : 'status'}>
          <Icon
            name={t.kind === 'error' ? 'alert' : 'check'}
            className="mt-0.5"
            style={{ color: t.kind === 'error' ? 'var(--del)' : 'var(--add)' }}
          />
          <div className="min-w-0 flex-1">
            <div className="font-medium">{t.title}</div>
            {t.detail && <pre>{t.detail}</pre>}
          </div>
          <button className="ib -mt-1 -mr-1.5" aria-label="Dismiss" onClick={() => dismiss(t.id)}>
            <Icon name="x" size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}
