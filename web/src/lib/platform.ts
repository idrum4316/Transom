const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

/** Label of the modifier key in shortcuts: "⌘" or "Ctrl". */
export const modKey = isMac ? '⌘' : 'Ctrl'

/** Label of the palette shortcut: "⌘K" or "Ctrl K". */
export const paletteKey = isMac ? '⌘K' : 'Ctrl K'
