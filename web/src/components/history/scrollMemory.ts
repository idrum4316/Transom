/** Where a list was left: how far it was scrolled, and the commit selected in it. */
export interface SavedScroll {
  offset: number
  selected: string
}

/** Scroll positions of lists by key, kept for the page's lifetime. */
export class ScrollMemory {
  private entries = new Map<string, SavedScroll>()

  save(key: string, offset: number, selected: string) {
    this.entries.set(key, { offset, selected })
  }

  /**
   * The offset to put the list under `key` back at, or null to leave it be.
   * A position is only put back for the commit it was left on: arriving with
   * another commit selected means being sent to that commit instead.
   */
  recall(key: string, selected: string): number | null {
    const saved = this.entries.get(key)
    return saved && saved.selected === selected ? saved.offset : null
  }
}

/**
 * The next step in putting a list back at `target`, given how far it can
 * scroll with what is loaded: scroll there, load more rows first, or settle
 * for as far as it goes when there is nothing more to load.
 */
export function restoreStep(target: number, maxOffset: number, canLoadMore: boolean): 'scroll' | 'load' | 'settle' {
  if (target <= maxOffset) return 'scroll'
  return canLoadMore ? 'load' : 'settle'
}
