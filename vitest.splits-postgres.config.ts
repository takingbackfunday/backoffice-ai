import { defineConfig } from 'vitest/config'
import base from './vitest.config'

const message = 'Set SPLITS_TEST_DATABASE_URL to a disposable loopback PostgreSQL URL with an explicit port and a database name ending in _test (no URL options).'
let url: URL
try {
  url = new URL(process.env.SPLITS_TEST_DATABASE_URL ?? '')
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
    include: [
      'src/lib/ledger/splits-postgres.ts',
      'src/lib/transactions/query.postgres.ts',
      'src/lib/ledger/foreign-project-masking.postgres.ts',
      'src/lib/mcp/finance-report.postgres.ts',
      'src/lib/period-locks/cash-rows-postgres.ts',
      'src/lib/background-jobs.postgres.ts',
      'src/lib/setup/business-type.postgres.ts',
      'src/lib/import.postgres.ts',
      'src/lib/domain/**/*.postgres.ts',
    ],
    // Each suite applies idempotent docs/sql DDL in beforeAll; run files
    // sequentially so DDL locks never deadlock with another file's fixtures.
    fileParallelism: false,
    hookTimeout: 30_000,
    testTimeout: 30_000,
  },
})
