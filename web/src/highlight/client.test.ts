import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHighlighter, type HighlightWorker } from './client'
import type { HighlightReply, HighlightRequest, Source } from './protocol'

class FakeWorker implements HighlightWorker {
  onmessage: HighlightWorker['onmessage'] = null
  onerror: HighlightWorker['onerror'] = null
  requests: HighlightRequest[] = []
  terminate = vi.fn()
  postMessage(request: HighlightRequest) {
    this.requests.push(request)
  }
  reply(reply: HighlightReply) {
    this.onmessage?.call(this as unknown as Worker, { data: reply } as MessageEvent)
  }
  finish() {
    const { id } = this.requests.at(-1)!
    this.reply({ id, type: 'started' })
    this.reply({ id, type: 'done', tokens: [] })
  }
}

const source = (text: string): Source[] => [{ language: 'go', text }]

function setup() {
  const workers: FakeWorker[] = []
  const highlight = createHighlighter(() => {
    const w = new FakeWorker()
    workers.push(w)
    return w
  }, 1000)
  return { workers, highlight }
}

const texts = (w: FakeWorker) => w.requests.map((r) => r.sources[0].text)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('createHighlighter', () => {
  it('sends one request at a time and skips those aborted while waiting', async () => {
    const { workers, highlight } = setup()
    const abort = new AbortController()
    const a = highlight(source('a'))
    const b = highlight(source('b'), abort.signal)
    const c = highlight(source('c'))
    expect(texts(workers[0])).toEqual(['a'])
    abort.abort()
    workers[0].finish()
    await expect(a).resolves.toEqual([])
    await expect(b).rejects.toThrow()
    expect(texts(workers[0])).toEqual(['a', 'c'])
    workers[0].finish()
    await expect(c).resolves.toEqual([])
    expect(workers).toHaveLength(1)
  })

  it('gives up on a request that runs too long and goes on in a new worker', async () => {
    const { workers, highlight } = setup()
    const a = highlight(source('a'))
    const b = highlight(source('b'))
    // Loading grammars does not count.
    vi.advanceTimersByTime(5000)
    expect(workers).toHaveLength(1)
    workers[0].reply({ id: workers[0].requests[0].id, type: 'started' })
    vi.advanceTimersByTime(1000)
    await expect(a).resolves.toBeNull()
    expect(workers[0].terminate).toHaveBeenCalled()
    expect(texts(workers[1])).toEqual(['b'])
    workers[1].finish()
    await expect(b).resolves.toEqual([])
  })

  it('rejects when the worker fails, and starts another for the next request', async () => {
    const { workers, highlight } = setup()
    const a = highlight(source('a'))
    workers[0].reply({ id: workers[0].requests[0].id, type: 'failed', message: 'no grammar' })
    await expect(a).rejects.toThrow('no grammar')
    const b = highlight(source('b'))
    workers[1].finish()
    await expect(b).resolves.toEqual([])
  })

  it('rejects when no worker can be started', async () => {
    const highlight = createHighlighter(() => {
      throw new Error('blocked')
    })
    await expect(highlight(source('a'))).rejects.toThrow('blocked')
  })
})
