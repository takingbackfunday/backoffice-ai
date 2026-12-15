import { createRequire } from 'node:module'
import { PrismaClient } from '@/generated/prisma/client'
import { PrismaNeon } from '@prisma/adapter-neon'

function localPgAdapter(connectionString: string) {
  let url: URL
  try { url = new URL(connectionString) } catch {
    throw new Error('PRISMA_LOCAL_PG requires a valid loopback *_test database URL.')
  }
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || !url.port ||
    !/^\/[a-z0-9_]+_test$/.test(url.pathname) || url.search || url.hash) {
    throw new Error('PRISMA_LOCAL_PG only accepts an explicit-port loopback database ending in _test with no URL options.')
  }
  const require = createRequire(import.meta.url)
  const { PrismaPg } = require('@prisma/adapter-pg') as typeof import('@prisma/adapter-pg')
  return new PrismaPg({ connectionString })
}

function createPrismaClient() {
  const connectionString = process.env.DATABASE_URL!
  const log = process.env.NODE_ENV === 'development' ? ['error', 'warn'] as const : ['error'] as const
  // Local Playwright/dev runs use a disposable loopback Postgres via PrismaPg;
  // deployed apps keep the Neon WebSocket adapter.
  if (process.env.PRISMA_LOCAL_PG === '1') {
    return new PrismaClient({ adapter: localPgAdapter(connectionString), log: [...log] })
  }
  // PrismaNeon uses @neondatabase/serverless WebSocket transport, which supports transactions
  const adapter = new PrismaNeon({ connectionString })
  return new PrismaClient({
    adapter,
    log: [...log],
  })
}

const globalForPrisma = globalThis as unknown as { prisma: PrismaClient }

export const prisma = globalForPrisma.prisma ?? createPrismaClient()

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma
