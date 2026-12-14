import { useSyncExternalStore } from 'react'

export type Theme = 'gray' | 'dark' | 'light'

export interface Prefs {
  theme: Theme
  diffLayout: 'split' | 'unified'
  hideWhitespace: boolean
}

const KEY = 'transom.prefs'
const defaults: Prefs = { theme: 'gray', diffLayout: 'split', hideWhitespace: false }

function load(): Prefs {
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return defaults
  }
}

let prefs = load()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setPrefs(patch: Partial<Prefs>) {
  prefs = { ...prefs, ...patch }
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs))
  } catch {
    // Private browsing: the choice simply lasts for this page.
  }
  document.documentElement.dataset.theme = prefs.theme
  listeners.forEach((l) => l())
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(subscribe, () => prefs)
}
