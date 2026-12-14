import pg from 'pg'
import { requireTestClerkKeys, requireTestDatabaseUrl, requireTestUser } from './env'

/**
 * Test-only DB/API fixture. It only talks to a disposable *_test/_e2e database
 * (validated by requireTestDatabaseUrl) and Clerk's test instance, and is used
 * to seed/read state around Playwright smoke assertions. Never point this at
 * production.
 */
export async function withTestDb<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: requireTestDatabaseUrl() })
  await client.connect()
  try {
    return await fn(client)
  } finally {
    await client.end()
  }
}

export async function clerkUserIdForRole(role: 'owner' | 'tenant' | 'fresh'): Promise<string> {
  const email = requireTestUser(role)
  const { secretKey } = requireTestClerkKeys()
  const res = await fetch(`https://api.clerk.com/v1/users?email_address[]=${encodeURIComponent(email)}`, {
    headers: { Authorization: `Bearer ${secretKey}` },
  })
  if (!res.ok) throw new Error(`Clerk test user lookup failed (${res.status})`)
  const users = await res.json() as Array<{ id: string; email_addresses?: Array<{ email_address: string }> }>
  const match = users.find(u => u.email_addresses?.some(e => e.email_address.toLowerCase() === email.toLowerCase())) ?? users[0]
  if (!match?.id) throw new Error(`No Clerk test user found for ${email}`)
  return match.id
}

export async function upsertPreference(
  clerkUserId: string,
  businessType: 'personal' | 'property' | 'freelance' | null,
  data: Record<string, unknown> = {},
) {
  await withTestDb(async (db) => {
    const existing = await db.query('select data from "UserPreference" where "userId" = $1', [clerkUserId])
    const merged = { ...((existing.rows[0]?.data as Record<string, unknown>) ?? {}), ...data }
    delete (merged as Record<string, unknown>).businessType
    if (existing.rowCount) {
      await db.query(
        'update "UserPreference" set "businessType" = $2::"BusinessType", data = $3::jsonb, "updatedAt" = now() where "userId" = $1',
        [clerkUserId, businessType, JSON.stringify(merged)],
      )
    } else {
      await db.query(
        'insert into "UserPreference" ("userId", "businessType", data, "updatedAt") values ($1, $2::"BusinessType", $3::jsonb, now())',
        [clerkUserId, businessType, JSON.stringify(merged)],
      )
    }
  })
}

export async function resetFreshUserClerkId(clerkUserId: string) {
  await withTestDb(async (db) => {
    await db.query('delete from "UserPreference" where "userId" = $1', [clerkUserId])
    await db.query('delete from "Category" where "userId" = $1', [clerkUserId])
    await db.query('delete from "CategoryGroup" where "userId" = $1', [clerkUserId])
    await db.query('delete from "Project" where "userId" = $1', [clerkUserId])
  })
}

export async function countInvoicePayments(invoiceId: string): Promise<number> {
  return withTestDb(async (db) => {
    const res = await db.query('select count(*)::int as count from "InvoicePayment" where "invoiceId" = $1', [invoiceId])
    return res.rows[0]?.count ?? 0
  })
}

export async function seedT01AssignmentFixture(clerkUserId: string, token: string) {
  let accountId = ''
  let workspaceId = ''
  let transactionId = ''
  let invoiceId = ''
  await withTestDb(async (db) => {
    let inst = await db.query('select id from "InstitutionSchema" limit 1')
    if (!inst.rowCount) {
      inst = await db.query(
        `insert into "InstitutionSchema" (id, name, country, "csvMapping", "updatedAt") values ($1, 'Smoke Bank', 'US', '{}'::jsonb, now()) returning id`,
        [`smoke-inst-${token}`],
      )
    }
    const institutionId = inst.rows[0].id
    const acc = await db.query(
      `insert into "Account" (id, "userId", "institutionSchemaId", name, type, currency, "updatedAt")
       values ($1, $2, $3, 'Smoke Checking', 'CHECKING', 'USD', now()) returning id`,
      [`smoke-acc-${token}`, clerkUserId, institutionId],
    )
    accountId = acc.rows[0].id
    const ws = await db.query(
      `insert into "Project" (id, "userId", name, slug, type, "updatedAt")
       values ($1, $2, $3, $4, 'CLIENT', now()) returning id`,
      [`smoke-ws-${token}`, clerkUserId, `Smoke Client ${token}`, `smoke-client-${token}`],
    )
    workspaceId = ws.rows[0].id
    const cp = await db.query(
      `insert into "ClientProfile" (id, "projectId", currency, "updatedAt") values ($1, $2, 'USD', now()) returning id`,
      [`smoke-cp-${token}`, workspaceId],
    )
    const inv = await db.query(
      `insert into "Invoice" (id, "clientProfileId", "invoiceNumber", status, "issueDate", "dueDate", currency, "updatedAt")
       values ($1, $2, $3, 'SENT', '2026-01-01', '2026-01-15', 'USD', now()) returning id`,
      [`smoke-inv-${token}`, cp.rows[0].id, `SMOKE-${token}`],
    )
    invoiceId = inv.rows[0].id
    await db.query(
      `insert into "InvoiceLineItem" (id, "invoiceId", description, quantity, "unitPrice", "isTaxLine")
       values ($1, $2, 'Rent', 1, '1200.00', false)`,
      [`smoke-li-${token}`, invoiceId],
    )
    const tx = await db.query(
      `insert into "Transaction" (id, "accountId", date, amount, description, tags, "rawData", "duplicateHash", "updatedAt")
       values ($1, $2, '2026-01-05', '1200.00', $3, '{}', '{}'::jsonb, $4, now()) returning id`,
      [`smoke-tx-${token}`, accountId, `Security deposit ${token}`, `smoke-dup-${token}`],
    )
    transactionId = tx.rows[0].id
  })
  return { accountId, workspaceId, transactionId, invoiceId }
}

export async function readTransactionWorkspace(transactionId: string): Promise<string | null> {
  return withTestDb(async (db) => {
    const res = await db.query('select "projectId" as workspace_id from "Transaction" where id = $1', [transactionId])
    return res.rows[0]?.workspace_id ?? null
  })
}

export async function readPreferenceBusinessType(clerkUserId: string): Promise<string | null> {
  return withTestDb(async (db) => {
    const res = await db.query('select "businessType" from "UserPreference" where "userId" = $1', [clerkUserId])
    return res.rows[0]?.businessType ?? null
  })
}

export async function countCategoryGroups(clerkUserId: string): Promise<number> {
  return withTestDb(async (db) => {
    const res = await db.query('select count(*)::int as count from "CategoryGroup" where "userId" = $1', [clerkUserId])
    return res.rows[0]?.count ?? 0
  })
}
