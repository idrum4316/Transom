import type { HighlightReply, HighlightRequest, Source } from './protocol'
import type { PackedTokens } from './tokens'

/** The parts of a Worker the client uses. */
export type HighlightWorker = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror'>

/** How long one request may tokenize before it is given up. */
const TIME_LIMIT_MS = 5000

interface Task {
  id: number
  sources: Source[]
  resolve: (tokens: PackedTokens[] | null) => void
  reject: (reason: unknown) => void
  signal?: AbortSignal
}

/**
 * Runs highlighting in a worker, one request at a time. Waiting here rather
 * than in the worker's own queue lets a request that is no longer wanted be
 * dropped before it starts, as when stepping quickly through files.
 */
export function createHighlighter(spawn: () => HighlightWorker, timeLimit = TIME_LIMIT_MS) {
  let worker: HighlightWorker | undefined
  let current: Task | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let lastId = 0
  const waiting: Task[] = []

  const settle = (finish: (task: Task) => void) => {
    clearTimeout(timer)
    const task = current
    current = undefined
    if (task) finish(task)
    next()
  }

  // A worker that failed or hangs is replaced by a new one for the next request.
  const discardWorker = () => {
    worker?.terminate()
    worker = undefined
  }

  const start = () => {
    const w = spawn()
    w.onmessage = ({ data: reply }: MessageEvent<HighlightReply>) => {
      if (w !== worker || reply.id !== current?.id) return
      if (reply.type === 'started') {
        // Not counted from the request: loading a grammar may take a slow network a while.
        timer = setTimeout(() => {
          discardWorker()
          settle((t) => t.resolve(null))
        }, timeLimit)
      } else if (reply.type === 'done') {
        settle((t) => t.resolve(reply.tokens))
      } else {
        // A module that failed to load stays failed in this worker.
        discardWorker()
        settle((t) => t.reject(new Error(reply.message)))
      }
    }
    w.onerror = (e) => {
      if (w !== worker) return
      discardWorker()
      const message = e instanceof ErrorEvent ? e.message : ''
      settle((t) => t.reject(new Error(message || 'The highlighting worker failed')))
    }
    return w
  }

  const next = () => {
    while (!current && waiting.length > 0) {
      const task = waiting.shift()!
      if (task.signal?.aborted) {
        task.reject(task.signal.reason)
        continue
      }
      current = task
      try {
        worker ??= start()
        worker.postMessage({ id: task.id, sources: task.sources } satisfies HighlightRequest)
      } catch (e) {
        discardWorker()
        current = undefined
        task.reject(e)
      }
    }
  }

  /** Tokenizes each source; null when that took too long to be worth it. */
  return (sources: Source[], signal?: AbortSignal) =>
    new Promise<PackedTokens[] | null>((resolve, reject) => {
      waiting.push({ id: ++lastId, sources, resolve, reject, signal })
      next()
    })
}

export const highlight = createHighlighter(
  () => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'highlight' }),
)
