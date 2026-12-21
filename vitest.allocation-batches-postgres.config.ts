import { defineConfig } from 'vitest/config'
import base from './vitest.config'

const message = 'Set ALLOCATION_BATCH_TEST_DATABASE_URL to a disposable loopback PostgreSQL URL with an explicit port and a database ending in _test (no URL options).'
let url: URL
try { url = new URL(process.env.ALLOCATION_BATCH_TEST_DATABASE_URL ?? '') } catch { throw new Error(message) }
if (!['postgresql:', 'postgres:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
  !url.port || !url.username || !/^\/[a-z][a-z0-9_]*_test$/.test(url.pathname) || url.search || url.hash) throw new Error(message)

export default defineConfig({ ...base, test: { ...base.test, include: ['src/lib/tax-close/allocation-batches.postgres.ts', 'src/lib/tax-close/allocation-security.postgres.ts', 'src/lib/period-locks/phase-one.postgres.ts'],
  fileParallelism: false, hookTimeout: 30_000, testTimeout: 30_000 } })
