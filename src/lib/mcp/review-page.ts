import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'
import { fingerprint } from '@/lib/domain/scope'
import { FinanceInputError } from './finance-data'

const policy = 'review-page:v1'
const lifetime = 15 * 60 * 1000

function restart(): never {
  throw new FinanceInputError('Restart this read without the cursor.')
}

function tag(body: string) {
  const secret = process.env.ENCRYPTION_SECRET
  if (!secret) throw new Error('Review paging unavailable')
  const key = Buffer.from(hkdfSync('sha256', secret, '', policy, 32))
  return createHmac('sha256', key).update(body).digest()
}

function position(cursor: string, context: string, version: string): number {
  if (cursor.length > 2048) restart()
  const match = /^([\w-]+)\.([\w-]{43})$/.exec(cursor)
  if (!match) restart()
  const [, body, signature] = match
  const supplied = Buffer.from(signature, 'base64url')
  if (supplied.length !== 32 || supplied.toString('base64url') !== signature ||
      !timingSafeEqual(supplied, tag(body))) restart()

  // Only parse authenticated payloads; never use an offset from the client.
  const page = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
  if (page.v !== 1 || page.context !== context || page.version !== version ||
      !Number.isSafeInteger(page.expires) || page.expires <= Date.now() ||
      !Number.isSafeInteger(page.index) || page.index < 1) restart()
  return page.index
}

/** `items` is the complete ordered result, recomputed in this request's snapshot. */
export function reviewPage<T, I extends { cursor?: string; limit: number }>({
  userId, tool, input, version, items,
}: { userId: string; tool: string; input: I; version: string; items: readonly T[] }) {
  const { cursor, ...args } = input
  const context = fingerprint([policy, userId, tool, Object.entries(args).sort(([a], [b]) => a.localeCompare(b))])
  const start = cursor === undefined ? 0 : position(cursor, context, version)
  if (start && start >= items.length) restart()
  const index = start + input.limit
  let nextCursor: string | null = null
  if (index < items.length) {
    const body = Buffer.from(JSON.stringify({
      v: 1, index, expires: Date.now() + lifetime, context, version,
    })).toString('base64url')
    nextCursor = `${body}.${tag(body).toString('base64url')}`
  }
  return { items: items.slice(start, index), nextCursor }
}
