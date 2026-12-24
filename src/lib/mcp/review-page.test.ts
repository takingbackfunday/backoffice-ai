import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { reviewPage } from './review-page'
import { reviewHandoff } from './review-handoff'

const args = {
  userId: 'private-owner', tool: 'get_review_item', version: 'digest',
  input: { reviewId: 'private-id', itemType: 'CATEGORY_GROUP', itemKey: 'private-key', itemVersion: 'v1', limit: 2 },
  items: ['private description', 'b', 'c'],
}
beforeEach(() => { vi.stubEnv('ENCRYPTION_SECRET', 'disposable test secret') })
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

it('binds the continuation to the owner, tool, normalized arguments and complete view', () => {
  const cursor = reviewPage(args).nextCursor!
  expect(Buffer.from(cursor.split('.')[0], 'base64url').toString()).not.toContain('private')
  const input = { ...args.input, cursor }
  const page = { ...args, input }
  expect(reviewPage(page)).toEqual({ items: ['c'], nextCursor: null })
  for (const change of [
    { userId: 'other' }, { tool: 'list_review_items' }, { version: 'new' },
    ...['reviewId', 'itemKey', 'itemType', 'itemVersion', 'disposition'].map(key => ({ input: { ...input, [key]: 'different' } })),
    { input: { ...input, limit: 1 } },
    ...['', 'x', cursor + 'a', 'a'.repeat(2049), 'x' + cursor.slice(1), cursor.slice(0, -1) + '='].map(cursor => ({ input: { ...input, cursor } })),
  ]) expect(() => reviewPage({ ...page, ...change })).toThrow('Restart this read without the cursor.')
  vi.stubEnv('ENCRYPTION_SECRET', 'rotated')
  expect(() => reviewPage(page)).toThrow('Restart this read')
})

it('expires after 15 minutes and cannot sign pages without a secret', () => {
  vi.useFakeTimers()
  const cursor = reviewPage(args).nextCursor!
  vi.advanceTimersByTime(900_000)
  expect(() => reviewPage({ ...args, input: { ...args.input, cursor } })).toThrow('Restart this read')
  vi.stubEnv('ENCRYPTION_SECRET', '')
  expect(() => reviewPage(args)).toThrow('unavailable')
})

it('encodes the exact drawer on the configured origin or omits disabled links', () => {
  vi.stubEnv('REVIEW_PILOT_ENABLED', '1')
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://example.test/base')
  expect(reviewHandoff('a/b', 'a&b?#')).toMatchObject({ appUrl: 'https://example.test/review/a%2Fb?item=a%26b%3F%23' })
  vi.stubEnv('REVIEW_PILOT_ENABLED', '0')
  expect(reviewHandoff()).toEqual({ available: false, reason: expect.any(String) })
})
