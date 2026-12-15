import { afterEach, describe, expect, it, vi } from 'vitest'
import { isJobAction } from './actions'
import { followJob, jobError } from './jobs'
import type { Job } from './types'

const job = (over: Partial<Job>): Job => ({
  id: 'j1',
  action: 'fetch',
  state: 'running',
  version: 0,
  progress: '',
  output: '',
  ...over,
})

/** Answers each request with the next response, recording the URLs asked for. */
function respondWith(...responses: (Job | Error)[]) {
  const urls: string[] = []
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(url)
    const next = responses.shift()
    if (!next) throw new Error('no more responses')
    if (next instanceof Error) throw next
    return new Response(JSON.stringify(next), { status: 200 })
  })
  return urls
}

describe('followJob', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('asks for news past the version it has until the job ends', async () => {
    const progress = job({ version: 1, progress: 'Receiving objects:  50% (1/2)', percent: 50 })
    const done = job({ version: 2, state: 'done', output: 'From origin' })
    const urls = respondWith(progress, done)
    const seen: Job[] = []
    const end = await followJob('repo', job({}), (j) => seen.push(j))
    expect(end).toEqual(done)
    expect(seen).toEqual([progress, done])
    expect(urls).toEqual(['/api/repos/repo/jobs/j1?since=0', '/api/repos/repo/jobs/j1?since=1'])
  })

  it('returns a finished job without asking', async () => {
    const urls = respondWith()
    const done = job({ state: 'canceled' })
    expect(await followJob('repo', done, () => {})).toBe(done)
    expect(urls).toEqual([])
  })

  it('rides out a lost connection', async () => {
    vi.useFakeTimers()
    respondWith(new TypeError('network down'), job({ version: 1, state: 'done' }))
    const end = followJob('repo', job({}), () => {})
    await vi.runAllTimersAsync()
    expect((await end).state).toBe('done')
  })

  it('gives up on a job the server no longer has', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'job not found' }), { status: 404 }))
    await expect(followJob('repo', job({}), () => {})).rejects.toThrow('job not found')
  })
})

describe('jobError', () => {
  it('carries the error and code of a failed job', () => {
    const err = jobError(job({ state: 'failed', error: { error: '! [rejected] main', code: 'push-rejected' } }))
    expect(err.message).toBe('! [rejected] main')
    expect(err.code).toBe('push-rejected')
  })
})

describe('isJobAction', () => {
  it('knows the network actions', () => {
    expect(['fetch', 'pull', 'push', 'commit', 'merge'].map((a) => isJobAction(a as never))).toEqual([
      true,
      true,
      true,
      false,
      false,
    ])
  })
})
