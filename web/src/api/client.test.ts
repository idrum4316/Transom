import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from './client'
import type { ErrorResponse } from './types'

function respond(status: number, body: unknown) {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }))
}

async function failure(p: Promise<unknown>): Promise<ApiError> {
  try {
    await p
  } catch (err) {
    if (err instanceof ApiError) return err
    throw err
  }
  throw new Error('request succeeded')
}

describe('ApiError', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('carries the code the server sends', async () => {
    const body: ErrorResponse = { error: "error: the branch 'side' is not fully merged", code: 'branch-not-merged' }
    respond(422, body)
    const err = await failure(api.action('repo', 'branch-delete', { name: 'side' }))
    expect(err.status).toBe(422)
    expect(err.message).toBe(body.error)
    expect(err.code).toBe('branch-not-merged')
  })

  it('has no code when the server sends none', async () => {
    respond(400, { error: 'missing ref' } satisfies ErrorResponse)
    const err = await failure(api.action('repo', 'merge', { ref: '' }))
    expect(err.message).toBe('missing ref')
    expect(err.code).toBeUndefined()
  })

  it('falls back to the status when the body is not JSON', async () => {
    vi.stubGlobal('fetch', async () => new Response('oops', { status: 502 }))
    const err = await failure(api.meta())
    expect(err.message).toBe('Request failed (502)')
    expect(err.code).toBeUndefined()
  })
})
