import { defineConfig } from 'vitest/config'
import base from './vitest.config'

const message = 'Set BULK_DELETE_TEST_DATABASE_URL to a disposable loopback PostgreSQL URL with an explicit port and a database name ending in _test (no URL options).'
let url: URL
try {
  url = new URL(process.env.BULK_DELETE_TEST_DATABASE_URL ?? '')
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
    include: ['src/app/api/transactions/bulk-delete/route.postgres.ts'],
    // The suite applies idempotent docs/sql DDL in beforeAll; run files
    // sequentially so DDL locks never deadlock with another file's fixtures.
    fileParallelism: false,
    hookTimeout: 30_000,
    testTimeout: 30_000,
  },
})
