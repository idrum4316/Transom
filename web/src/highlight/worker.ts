import { loadLanguage, tokenize } from './grammars'
import type { HighlightReply, HighlightRequest } from './protocol'

// The DOM types describe a window; this is the part of a worker's scope used here.
const scope = self as unknown as {
  onmessage: ((e: MessageEvent<HighlightRequest>) => void) | null
  postMessage: (reply: HighlightReply, transfer?: Transferable[]) => void
}

scope.onmessage = async ({ data: { id, sources } }) => {
  try {
    await Promise.all(sources.map((s) => loadLanguage(s.language)))
    scope.postMessage({ id, type: 'started' })
    const tokens = sources.map((s) => tokenize(s.text, s.language))
    scope.postMessage(
      { id, type: 'done', tokens },
      tokens.flatMap((t) => [t.index.buffer, t.data.buffer]),
    )
  } catch (e) {
    scope.postMessage({ id, type: 'failed', message: String(e) })
  }
}
