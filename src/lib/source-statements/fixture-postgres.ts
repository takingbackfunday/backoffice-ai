import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import pg from 'pg'
import { afterAll, beforeAll } from 'vitest'
import { PrismaClient } from '@/generated/prisma/client'

// Serial, disposable PostgreSQL 16+ only. The role and import suites each
// provision their own logins; they never adopt a pre-existing role.
export const APP_ROLE = 'backoffice_app'
const OPERATOR_ROLE = 'backoffice_operator'

function parseTestDatabaseUrl(raw: string): URL {
  let url: URL
  try { url = new URL(raw) } catch { throw new Error('SOURCE_STATEMENTS_TEST_DATABASE_URL is not a valid URL') }
  if (!['postgresql:', 'postgres:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname)
    || !url.port || !url.username || !/^\/[a-z][a-z0-9_]*_test$/.test(url.pathname) || url.search || url.hash) {
    throw new Error('Set SOURCE_STATEMENTS_TEST_DATABASE_URL to an explicit-port loopback PostgreSQL *_test database without URL options.')
  }
  return url
}

function urlForRole(base: URL, role: string, password: string): string {
  const url = new URL(base.toString())
  url.username = role
  url.password = password
  return url.toString()
}

export let adminPg: pg.Client
export let adminDb: PrismaClient
export let appDb: PrismaClient
export let operatorDb: PrismaClient
const createdRoles: string[] = []

// Use the production entry point, including ordering, transaction and skip
// logic. Never inherit an ambient DIRECT_URL or other connection settings.
export function runGuards() {
  const url = parseTestDatabaseUrl(process.env.SOURCE_STATEMENTS_TEST_DATABASE_URL ?? '')
  const result = spawnSync(process.execPath, ['scripts/apply-sql-guards.mjs'], {
    env: { NODE_ENV: 'test', DIRECT_URL: url.href }, encoding: 'utf8', timeout: 15_000,
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr || 'Guard runner failed')
  return result.stdout
}

beforeAll(async () => {
  const raw = process.env.SOURCE_STATEMENTS_TEST_DATABASE_URL
  if (!raw) throw new Error('SOURCE_STATEMENTS_TEST_DATABASE_URL is required for role.postgres.ts')
  const adminUrl = parseTestDatabaseUrl(raw)

  adminPg = new pg.Client({ connectionString: raw })
  await adminPg.connect()
  await adminPg.query("SELECT pg_advisory_lock(hashtextextended('test:source-statement-roles', 0))")

  // Refuse BEFORE any grant/role change if a dedicated role already exists:
  // this suite must never mutate a shared cluster's roles.
  const existing = await adminPg.query<{ rolname: string }>(
    'SELECT rolname FROM pg_roles WHERE rolname IN ($1, $2)', [APP_ROLE, OPERATOR_ROLE],
  )
  if (existing.rows.length > 0) {
    throw new Error(
      `Refusing to run: ${existing.rows.map(r => r.rolname).join(', ')} already exists on this cluster. ` +
      'Use a fresh disposable PostgreSQL cluster for role.postgres.ts.',
    )
  }

  const tables = await adminPg.query<{ batch: string | null; line: string | null }>(
    `SELECT to_regclass('public."SourceStatementBatch"')::text AS batch,
            to_regclass('public."SourceStatementLine"')::text AS line`,
  )
  if (!tables.rows[0]?.batch || !tables.rows[0]?.line) {
    throw new Error('Source statement tables missing: apply migrations and `pnpm db:guards` to the disposable database first')
  }

  // Create ONLY this run's login roles, with throwaway in-memory passwords
  // (hex-only, so embedding in the CREATE ROLE literal is safe; role names
  // are the two internal constants). They die with DROP ROLE in afterAll.
  const passwords: Record<string, string> = {}
  for (const role of [APP_ROLE, OPERATOR_ROLE]) {
    const password = randomBytes(24).toString('hex')
    await adminPg.query(
      `CREATE ROLE ${role} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`,
    )
    createdRoles.push(role)
    passwords[role] = password
  }

  if (!runGuards().includes('synced grants')) throw new Error('Expected a full role grant sync')

  adminDb = new PrismaClient({ adapter: new PrismaPg({ connectionString: raw }) })
  appDb = new PrismaClient({
    adapter: new PrismaPg({ connectionString: urlForRole(adminUrl, APP_ROLE, passwords[APP_ROLE]) }),
  })
  operatorDb = new PrismaClient({
    adapter: new PrismaPg({ connectionString: urlForRole(adminUrl, OPERATOR_ROLE, passwords[OPERATOR_ROLE]) }),
  })
})
afterAll(async () => {
  await Promise.allSettled([adminDb?.$disconnect(), appDb?.$disconnect(), operatorDb?.$disconnect()])
  try {
    // Touch nothing unless this run created the roles. RESTRICT throughout:
    // if a role unexpectedly owns a dependent object, fail visibly instead
    // of cascading. Our per-test finally blocks restore grants/memberships,
    // so DROP OWNED here only clears this run's privilege grants.
    if (createdRoles.length > 0) {
      await adminPg.query('ROLLBACK')
      const owned = await adminPg.query(`SELECT FROM pg_shdepend d JOIN pg_roles r ON d.refobjid = r.oid
        WHERE d.refclassid = 'pg_authid'::regclass AND d.deptype = 'o' AND r.rolname = ANY($1)`, [createdRoles])
      if (owned.rowCount) throw new Error('Fixture ownership was not restored; refusing to drop owned objects.')
      await adminPg.query(`DROP OWNED BY ${createdRoles.join(', ')} RESTRICT`)
      for (const role of createdRoles) await adminPg.query(`DROP ROLE IF EXISTS ${role}`)
    }
  } finally {
    await adminPg?.end()
  }
})
