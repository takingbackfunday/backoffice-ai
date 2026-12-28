import { describe, expect, it, vi } from 'vitest'
import {
  beginSourceChecksLoad,
  buildSourceChecksUrl,
  fetchSourceChecks,
  sourceChecksKey,
  visibleSourceChecks,
  type SourceChecksState,
} from './use-source-checks'
import type { ScopedStatementChecks } from '@/lib/source-statements/check'

const AS_OF = '2026-12-28T10:15:00.000Z'

const scoped = (checks: ScopedStatementChecks['checks'] = []): ScopedStatementChecks => ({ asOf: AS_OF, checks })

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('sourceChecksKey', () => {
  it('is inactive without an account', () => {
    expect(sourceChecksKey({})).toBe('')
    expect(sourceChecksKey({ accountId: '' })).toBe('')
    expect(sourceChecksKey({ accountId: null })).toBe('')
  })

  it('keys by account, date scope, and refreshKey', () => {
    const base = { accountId: 'acc-1', dateFrom: '2026-01-01', dateTo: '2026-01-31', refreshKey: 0 }
    expect(sourceChecksKey(base)).toBe('acc-1|2026-01-01|2026-01-31|0')
    expect(sourceChecksKey({ ...base, refreshKey: 1 })).not.toBe(sourceChecksKey(base))
    expect(sourceChecksKey({ ...base, accountId: 'acc-2' })).not.toBe(sourceChecksKey(base))
    expect(sourceChecksKey({ ...base, dateTo: undefined })).not.toBe(sourceChecksKey(base))
  })
})

describe('buildSourceChecksUrl', () => {
  it('builds the endpoint with only the present bounds', () => {
    expect(buildSourceChecksUrl({ accountId: 'acc-1' })).toBe('/api/transactions/source-checks?accountId=acc-1')
    expect(buildSourceChecksUrl({ accountId: 'acc-1', dateFrom: '2026-01-01', dateTo: '2026-01-31' }))
      .toBe('/api/transactions/source-checks?accountId=acc-1&dateFrom=2026-01-01&dateTo=2026-01-31')
    expect(buildSourceChecksUrl({ accountId: 'acc 1', dateFrom: '', dateTo: '2026-01-31' }))
      .toBe('/api/transactions/source-checks?accountId=acc+1&dateTo=2026-01-31')
  })
})

describe('keyed visibility (no stale flash across accounts)', () => {
  const loaded: SourceChecksState = {
    key: 'acc-1|2026-01-01|2026-01-31|0',
    data: scoped(),
    error: null,
    loading: false,
  }

  it('hides a prior account result while the next account loads', () => {
    const nextKey = sourceChecksKey({ accountId: 'acc-2', dateFrom: '2026-01-01', dateTo: '2026-01-31' })
    expect(visibleSourceChecks(loaded, nextKey)).toEqual({ checks: null, loading: true, error: null })
  })

  it('hides a prior result after a refreshKey bump (post-edit refresh)', () => {
    const nextKey = sourceChecksKey({ accountId: 'acc-1', dateFrom: '2026-01-01', dateTo: '2026-01-31', refreshKey: 1 })
    expect(visibleSourceChecks(loaded, nextKey)).toEqual({ checks: null, loading: true, error: null })
  })

  it('is fully silent when inactive (no account / flag off)', () => {
    expect(visibleSourceChecks(loaded, '')).toEqual({ checks: null, loading: false, error: null })
  })

  it('shows the settled result and error only for the current key', () => {
    expect(visibleSourceChecks(loaded, loaded.key)).toEqual({ checks: loaded.data, loading: false, error: null })
    const failed: SourceChecksState = { key: loaded.key, data: null, error: 'Record not found.', loading: false }
    expect(visibleSourceChecks(failed, loaded.key)).toEqual({ checks: null, loading: false, error: 'Record not found.' })
  })

  it('beginning a load drops any prior data and error', () => {
    const dirty: SourceChecksState = { key: 'acc-1|||0', data: scoped(), error: 'boom', loading: false }
    expect(beginSourceChecksLoad('acc-2|||0')).toEqual({
      key: 'acc-2|||0',
      data: null,
      error: null,
      loading: true,
    })
    expect(dirty.data).not.toBeNull()
  })
})

describe('fetchSourceChecks', () => {
  it('fetches the scoped URL with the abort signal and no-store cache', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(200, scoped([{ status: 'failed', batchId: 'b1', asOf: AS_OF, deliveryCount: 1 }])))
    const controller = new AbortController()
    const result = await fetchSourceChecks({
      accountId: 'acc-1', dateFrom: '2026-01-01', signal: controller.signal, fetchFn: fetchFn as never,
    })
    expect(result).toEqual(scoped([{ status: 'failed', batchId: 'b1', asOf: AS_OF, deliveryCount: 1 }]))
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/transactions/source-checks?accountId=acc-1&dateFrom=2026-01-01')
    expect(init.signal).toBe(controller.signal)
    expect(init.cache).toBe('no-store')
  })

  it('propagates the server error message on failure', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(404, { data: null, error: 'Record not found.' }))
    await expect(fetchSourceChecks({ accountId: 'acc-x', fetchFn: fetchFn as never }))
      .rejects.toThrow('Record not found.')
  })

  it('falls back to a generic message when the failure has no usable error text', async () => {
    const fetchFn = vi.fn(async () => jsonResponse(500, { data: null, error: null }))
    await expect(fetchSourceChecks({ accountId: 'acc-1', fetchFn: fetchFn as never }))
      .rejects.toThrow('Could not load the bank check.')
  })

  it('rejects malformed success bodies instead of guessing a result', async () => {
    for (const body of [{ checks: [] }, { asOf: AS_OF }, { asOf: 42, checks: [] }, null, 'nope']) {
      const fetchFn = vi.fn(async () => jsonResponse(200, body))
      await expect(fetchSourceChecks({ accountId: 'acc-1', fetchFn: fetchFn as never }))
        .rejects.toThrow('Could not load the bank check.')
    }
  })

  it('rejects an unparseable body', async () => {
    const fetchFn = vi.fn(async () => new Response('not json', { status: 200 }))
    await expect(fetchSourceChecks({ accountId: 'acc-1', fetchFn: fetchFn as never }))
      .rejects.toThrow('Could not load the bank check.')
  })

  it('propagates AbortError so callers can cancel stale requests silently', async () => {
    const abort = new Error('aborted')
    abort.name = 'AbortError'
    const fetchFn = vi.fn(async () => { throw abort })
    await expect(fetchSourceChecks({ accountId: 'acc-1', fetchFn: fetchFn as never }))
      .rejects.toBe(abort)
  })
})
