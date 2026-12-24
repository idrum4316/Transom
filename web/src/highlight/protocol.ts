import type { Language } from './languages'
import type { PackedTokens } from './tokens'

/** A text to highlight on its own. */
export interface Source {
  language: Language
  text: string
}

export interface HighlightRequest {
  id: number
  sources: Source[]
}

/**
 * What the worker answers a request with: 'started' once the grammars are
 * loaded, then its tokens, one entry per source, or why it failed.
 */
export type HighlightReply =
  | { id: number; type: 'started' }
  | { id: number; type: 'done'; tokens: PackedTokens[] }
  | { id: number; type: 'failed'; message: string }
