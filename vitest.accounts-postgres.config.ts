import { defineConfig } from 'vitest/config'
import base from './vitest.config'

const url = new URL(process.env.ACCOUNTS_TEST_DATABASE_URL || 'about:blank')
if (!['postgresql:', 'postgres:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname)
  || !url.port || !url.username || !/^\/[a-z][a-z0-9_]*_test$/.test(url.pathname) || url.search || url.hash) {
  throw new Error('Set ACCOUNTS_TEST_DATABASE_URL to an explicit-port loopback PostgreSQL *_test database without URL options.')
}

export default defineConfig({ ...base, test: { ...base.test, include: ['src/lib/accounts.postgres.ts', 'src/lib/mcp/accounts.postgres.ts'],
  hookTimeout: 30_000, testTimeout: 30_000 } })
