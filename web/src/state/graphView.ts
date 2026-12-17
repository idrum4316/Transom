/**
 * Which refs the history graph follows in each repository, as the user
 * chose them, kept in localStorage so the choice survives a reload.
 */
import { useSyncExternalStore } from 'react'
import type { GraphView } from '../api/client'
import type { GraphScope } from '../api/types'

export interface ChosenView {
  /** Absent until the user picks a scope: the server then picks one from the repository's size. */
  scope?: GraphScope
  /** Local branches hidden from the graph, by name. */
  hide: readonly string[]
  /** Refs added to the graph, by full name. */
  show: readonly string[]
}

const scopes: readonly GraphScope[] = ['all', 'local', 'current']
const key = (repo: string) => `transom.graph.${repo}`
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s) => typeof s === 'string') : [])

/** A stored view as written by any version, or one that is not a view at all. */
export function parseView(json: string | null): ChosenView {
  try {
    const v: unknown = JSON.parse(json ?? '{}')
    if (typeof v !== 'object' || v === null) return { hide: [], show: [] }
    const { scope, hide, show } = v as Record<string, unknown>
    return {
      scope: scopes.find((s) => s === scope),
      hide: strings(hide),
      show: strings(show),
    }
  } catch {
    return { hide: [], show: [] }
  }
}

/** What to ask the server for. */
export function requestedView(v: ChosenView): GraphView {
  return { scope: v.scope ?? 'auto', hide: v.hide, show: v.show }
}

const views = new Map<string, ChosenView>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The view chosen in a repository; the same object until it changes. */
export function chosenView(repo: string): ChosenView {
  let v = views.get(repo)
  if (!v) {
    let stored: string | null = null
    try {
      stored = localStorage.getItem(key(repo))
    } catch {
      // Storage refused: start from the defaults.
    }
    v = parseView(stored)
    views.set(repo, v)
  }
  return v
}

export function updateView(repo: string, change: (v: ChosenView) => ChosenView) {
  const next = change(chosenView(repo))
  views.set(repo, next)
  try {
    localStorage.setItem(key(repo), JSON.stringify(next))
  } catch {
    // Private browsing: the choice simply lasts for this page.
  }
  listeners.forEach((l) => l())
}

/** Adds an item to a list, or takes it out if it is there. */
export const toggled = (list: readonly string[], item: string): string[] =>
  list.includes(item) ? list.filter((x) => x !== item) : [...list, item]

export function useChosenView(repo: string): ChosenView {
  return useSyncExternalStore(subscribe, () => chosenView(repo))
}
