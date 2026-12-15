import { api, ApiError } from './client'
import type { Job } from './types'

/** How often, and how long apart, following a job retries when the server can't be reached. */
const RETRIES = 5
const RETRY_MS = 1000
/**
 * Least time between asking for news of a running job. git redraws a meter
 * many times a second, and the server answers as soon as anything changes.
 */
const UPDATE_MS = 200

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Follows a job until it ends, calling onUpdate with each new state, and
 * resolves with the finished job. A lost connection is retried a few times;
 * other failures, and aborting, reject.
 */
export async function followJob(
  repo: string,
  job: Job,
  onUpdate: (job: Job) => void,
  signal?: AbortSignal,
): Promise<Job> {
  let failures = 0
  while (job.state === 'running') {
    try {
      job = await api.job(repo, job.id, job.version, signal)
      failures = 0
    } catch (err) {
      signal?.throwIfAborted()
      if (!(err instanceof ApiError) || err.status !== 0 || ++failures > RETRIES) throw err
      await sleep(RETRY_MS)
      continue
    }
    onUpdate(job)
    if (job.state === 'running') await sleep(UPDATE_MS)
  }
  return job
}

/** The error a failed job ended with, as the action would have thrown it. */
export function jobError(job: Job): ApiError {
  return new ApiError(422, job.error?.error ?? `${job.action} failed`, job.error?.code)
}
