import { defineConfig } from 'vitest/config'
import base from './vitest.config'

const message = 'Set REVIEW_APPLY_TEST_DATABASE_URL to a disposable loopback PostgreSQL URL with an explicit port and a database name ending in _test (no URL options).'
const value = process.env.REVIEW_APPLY_TEST_DATABASE_URL
let url: URL
try {
  url = new URL(value ?? '')
} catch {
  throw new Error(message)
}
if (!['postgresql:', 'postgres:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname)
  || !url.port || !url.username || !/^\/[a-z][a-z0-9_]*_test$/.test(url.pathname) || url.search || url.hash) {
  throw new Error(message)
}

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ['src/lib/mcp/review-apply.postgres.ts'],
    // Each flow runs several full enriched snapshots inside serializable
    // transactions (request / approve / apply, plus twin web commits), and
    // the concurrency cases intentionally contend for the confirmation row
    // lock; allow well beyond the handlers' own 30 s transaction timeout
    // so a slow disposable database cannot flake setup or assertions.
    hookTimeout: 120_000,
    testTimeout: 120_000,
  },
})
