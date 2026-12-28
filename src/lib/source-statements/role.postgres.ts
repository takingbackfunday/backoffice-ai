import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Account } from '@/generated/prisma/client'
import { accountImpact } from '@/lib/accounts'
import { adminDb, adminPg, appDb, operatorDb, APP_ROLE } from './fixture-postgres'
import { countSourceStatementsForOwner, purgeSourceStatementsForOwner } from './purge'
import { assertSourceCaptureRole } from './role'

let userId!: string
let foreignUserId!: string
let account!: Account
let foreignAccount!: Account
let bankId!: string

const ignore = async (run: () => Promise<unknown>) => { try { await run() } catch { /* best-effort cleanup */ } }

beforeEach(async () => {
  const token = randomUUID()
  userId = `owner-${token}`
  foreignUserId = `foreign-${token}`
  const bank = await adminDb.institutionSchema.create({
    data: { name: `Bank ${token}`, country: 'US', csvMapping: {} },
  })
  bankId = bank.id
  account = await adminDb.account.create({
    data: { userId, name: 'Checking', type: 'CHECKING', institutionSchemaId: bank.id, currency: 'USD' },
  })
  foreignAccount = await adminDb.account.create({
    data: { userId: foreignUserId, name: 'Foreign Checking', type: 'CHECKING', institutionSchemaId: bank.id, currency: 'USD' },
  })
})

afterEach(async () => {
  await ignore(() => purgeSourceStatementsForOwner(adminDb, userId))
  await ignore(() => purgeSourceStatementsForOwner(adminDb, foreignUserId))
  await ignore(() => adminDb.account.deleteMany({ where: { id: { in: [account.id, foreignAccount.id] } } }))
  await ignore(() => adminDb.institutionSchema.delete({ where: { id: bankId } }))
})

async function withAdminSql(applySql: string, restoreSql: string, run: () => Promise<void>): Promise<void> {
  await adminPg.query(applySql)
  try {
    await run()
  } finally {
    await adminPg.query(restoreSql)
  }
}

const expectAppGateRejection = (pattern: RegExp) =>
  expect(appDb.$transaction(tx => assertSourceCaptureRole(tx))).rejects.toThrow(pattern)

const batchData = (accountId: string) => ({
  accountId,
  deliveryId: `delivery-${randomUUID()}`,
  fileIndex: 0,
  fileCount: 1,
  requestDigest: 'request-digest',
  evidenceDigest: 'evidence-digest',
  parserVersion: 'csv-v1',
  inputCount: 1,
  basis: 'DECLARED_PERIOD' as const,
  completeness: 'INCOMPLETE' as const,
  declaredPeriodStart: new Date('2026-12-01T00:00:00.000Z'),
  declaredPeriodEnd: new Date('2026-12-31T00:00:00.000Z'),
  currency: 'USD',
  currencyBasis: 'ACCOUNT' as const,
  insertedCount: 1,
  matchedExistingCount: 0,
  sourceOnlyCount: 0,
  excludedCount: 0,
  lockedCount: 0,
  unreadableCount: 0,
  rejectedCount: 0,
  ambiguousCount: 0,
})

const seedAsAdmin = async (forAccount: Account = account) => {
  const batch = await adminDb.sourceStatementBatch.create({ data: batchData(forAccount.id) })
  const line = await adminDb.sourceStatementLine.create({
    data: {
      batchId: batch.id,
      accountId: forAccount.id,
      sourceOrdinal: 0,
      date: new Date('2026-12-05T00:00:00.000Z'),
      amount: '-12.50',
      currency: 'USD',
      descriptionOriginal: 'Coffee Shop',
      bankHash: `hash-${randomUUID()}`,
      occurrence: 0,
      transactionId: null,
      outcome: 'INSERTED' as const,
    },
  })
  return { batch, line }
}

it('admits the real backoffice_app login and captures batch+line on the same transaction', async () => {
  const batchId = await appDb.$transaction(async tx => {
    await assertSourceCaptureRole(tx)
    const batch = await tx.sourceStatementBatch.create({ data: batchData(account.id) })
    await tx.sourceStatementLine.create({
      data: {
        batchId: batch.id,
        accountId: account.id,
        sourceOrdinal: 0,
        date: new Date('2026-12-05T00:00:00.000Z'),
        amount: '-12.50',
        currency: 'USD',
        descriptionOriginal: 'Coffee Shop',
        bankHash: `hash-${randomUUID()}`,
        occurrence: 0,
        transactionId: null,
        outcome: 'INSERTED' as const,
      },
    })
    return batch.id
  })
  expect(await adminDb.sourceStatementBatch.count({ where: { id: batchId } })).toBe(1)
  expect(await adminDb.sourceStatementLine.count({ where: { batchId } })).toBe(1)
})

it('actually denies the app role DELETE and UPDATE on source evidence', async () => {
  const { batch, line } = await seedAsAdmin()
  await expect(appDb.$executeRaw`DELETE FROM public."SourceStatementLine" WHERE id = ${line.id}`)
    .rejects.toThrow(/permission denied/)
  await expect(appDb.$executeRaw`UPDATE public."SourceStatementBatch" SET "currency" = 'EUR' WHERE id = ${batch.id}`)
    .rejects.toThrow(/permission denied/)
  expect(await adminDb.sourceStatementLine.count({ where: { id: line.id } })).toBe(1)
})

it('actually denies the app role TRUNCATE on source evidence', async () => {
  await seedAsAdmin()
  await expect(appDb.$executeRaw`TRUNCATE public."SourceStatementBatch", public."SourceStatementLine"`)
    .rejects.toThrow(/permission denied/)
  expect(await adminDb.sourceStatementBatch.count({ where: { accountId: account.id } })).toBe(1)
})

it('actually denies the app role purge EXECUTE, but the operator purge succeeds', async () => {
  await seedAsAdmin()
  const foreign = await seedAsAdmin(foreignAccount)
  // The real app role's SELECT grant on SourceStatementBatch makes the
  // account-deletion probe see the evidence blocker before the purge.
  expect((await accountImpact(appDb, userId, account.id)).blockers).toEqual(expect.arrayContaining([
    expect.objectContaining({
      label: 'source statement evidence batch', count: 1, hint: expect.stringMatching(/operator/i),
    }),
  ]))
  await expect(appDb.$queryRaw`SELECT * FROM public.backoffice_purge_source_statements_for_owner(${userId})`)
    .rejects.toThrow(/permission denied/)

  expect(await countSourceStatementsForOwner(operatorDb, userId)).toEqual({ batches: 1, lines: 1 })
  expect(await purgeSourceStatementsForOwner(operatorDb, userId)).toEqual({ batchesDeleted: 1, linesDeleted: 1 })
  expect((await accountImpact(appDb, userId, account.id)).blockers
    .some(b => /source statement evidence/i.test(b.label))).toBe(false)
  expect(await countSourceStatementsForOwner(operatorDb, userId)).toEqual({ batches: 0, lines: 0 })
  expect(await adminDb.sourceStatementBatch.count({ where: { accountId: account.id } })).toBe(0)
  expect(await adminDb.sourceStatementLine.count({ where: { id: foreign.line.id } })).toBe(1)
})

it('keeps account deletion probes working without exposing legacy credentials', async () => {
  await adminDb.encryptedCredential.create({ data: { accountId: account.id, ciphertext: 'x', iv: 'y', authTag: 'z' } })
  try {
    expect((await accountImpact(appDb, userId, account.id)).blockers).toEqual([{ label: 'bank credential', count: 1 }])
    await expect(appDb.$queryRaw`SELECT ciphertext FROM "EncryptedCredential"`).rejects.toThrow(/permission denied/)
    await expect(appDb.$queryRaw`SELECT steps FROM "BankPlaybook"`).rejects.toThrow(/permission denied/)
    await expect(appDb.$executeRaw`DELETE FROM "EncryptedCredential" WHERE "accountId" = ${account.id}`)
      .rejects.toThrow(/permission denied/)
  } finally {
    await adminDb.encryptedCredential.deleteMany({ where: { accountId: account.id } })
  }
})

it('inserts a worker event with its generated sequence ID', async () => {
  const session = await appDb.bankImportSession.create({
    data: { userId, accountId: account.id, bankKey: 'synthetic', dateFrom: '2026-12-01',
      dateTo: '2026-12-31', expiresAt: new Date('2027-01-01T00:00:00Z') },
  })
  try {
    const event = await appDb.bankImportEvent.create({
      data: { sessionId: session.id, type: 'status', message: 'synthetic' },
    })
    expect(event.id).toBeGreaterThan(0)
  } finally {
    await adminDb.bankImportSession.delete({ where: { id: session.id } })
  }
})

it('refuses the database owner login', async () => {
  await expect(adminDb.$transaction(tx => assertSourceCaptureRole(tx)))
    .rejects.toThrow(/session_user must be backoffice_app/)
})

it('refuses the operator login (purge rights do not imply capture rights)', async () => {
  await expect(operatorDb.$transaction(tx => assertSourceCaptureRole(tx)))
    .rejects.toThrow(/session_user must be backoffice_app/)
})

it('refuses a SET ROLE spoof from the owner login on the same connection', async () => {
  await expect(adminDb.$transaction(async tx => {
    await tx.$executeRaw`SET ROLE backoffice_app`
    await assertSourceCaptureRole(tx)
  })).rejects.toThrow(/SET ROLE detected/)
})

it.each([
  { privilege: 'SELECT', table: 'SourceStatementBatch', restore: 'GRANT SELECT ON TABLE public."SourceStatementBatch" TO backoffice_app' },
  { privilege: 'INSERT', table: 'SourceStatementLine', restore: 'GRANT INSERT ON TABLE public."SourceStatementLine" TO backoffice_app' },
])('refuses capture missing $privilege on $table', async ({ privilege, table, restore }) => {
  await withAdminSql(
    `REVOKE ${privilege} ON TABLE public."${table}" FROM backoffice_app`,
    restore,
    () => expectAppGateRejection(new RegExp(`missing ${privilege} on ${table}`)),
  )
})

it.each([
  { privilege: 'UPDATE', table: 'SourceStatementBatch' },
  { privilege: 'DELETE', table: 'SourceStatementLine' },
  { privilege: 'TRUNCATE', table: 'SourceStatementLine' },
  { privilege: 'TRIGGER', table: 'SourceStatementBatch' },
])('refuses capture holding forbidden $privilege on $table', async ({ privilege, table }) => {
  await withAdminSql(
    `GRANT ${privilege} ON TABLE public."${table}" TO backoffice_app`,
    `REVOKE ${privilege} ON TABLE public."${table}" FROM backoffice_app`,
    () => expectAppGateRejection(new RegExp(`forbidden ${privilege} on ${table}`)),
  )
})

it('refuses capture holding a column-level UPDATE grant', async () => {
  await withAdminSql(
    'GRANT UPDATE ("currency") ON TABLE public."SourceStatementBatch" TO backoffice_app',
    'REVOKE UPDATE ("currency") ON TABLE public."SourceStatementBatch" FROM backoffice_app',
    () => expectAppGateRejection(/column-level UPDATE/),
  )
})

it.each(['backoffice_app', 'PUBLIC'])('refuses purge EXECUTE granted to %s', async grantee => {
  await withAdminSql(
    `GRANT EXECUTE ON FUNCTION public.backoffice_purge_source_statements_for_owner(text) TO ${grantee}`,
    `REVOKE EXECUTE ON FUNCTION public.backoffice_purge_source_statements_for_owner(text) FROM ${grantee}`,
    () => expectAppGateRejection(/purge EXECUTE granted/),
  )
})

it('requires the operator to use the purge function rather than direct deletes', async () => {
  await withAdminSql(
    'GRANT DELETE ON "SourceStatementLine" TO backoffice_operator',
    'REVOKE DELETE ON "SourceStatementLine" FROM backoffice_operator',
    () => expectAppGateRejection(/unsafe purge/),
  )
})

it('rejects delegable read access to source evidence', async () => {
  await withAdminSql(
    'GRANT SELECT ON "SourceStatementBatch" TO backoffice_app WITH GRANT OPTION',
    'REVOKE GRANT OPTION FOR SELECT ON "SourceStatementBatch" FROM backoffice_app',
    () => expectAppGateRejection(/grant option/),
  )
})

it.each([
  ['SECURITY INVOKER', 'SECURITY DEFINER'],
  ['SET search_path = public', 'SET search_path = public, pg_temp'],
])('refuses a purge configured with %s', async (change, restore) => {
  const alter = 'ALTER FUNCTION public.backoffice_purge_source_statements_for_owner(text)'
  await withAdminSql(`${alter} ${change}`, `${alter} ${restore}`, () => expectAppGateRejection(/unsafe purge/))
})

it('refuses an ineffective operator grant', async () => {
  const grant = 'EXECUTE ON FUNCTION public.backoffice_purge_source_statements_for_owner(text)'
  await withAdminSql(`REVOKE ${grant} FROM backoffice_operator`, `GRANT ${grant} TO backoffice_operator`,
    () => expectAppGateRejection(/unsafe purge/))
})

it('refuses capture when the app role IS a member of the operator role', async () => {
  await withAdminSql(
    'GRANT backoffice_operator TO backoffice_app',
    'REVOKE backoffice_operator FROM backoffice_app',
    () => expectAppGateRejection(/is a member of another role/),
  )
})

it('refuses capture when the app role holds CREATE on schema public', async () => {
  await withAdminSql(
    'GRANT CREATE ON SCHEMA public TO backoffice_app',
    'REVOKE CREATE ON SCHEMA public FROM backoffice_app',
    () => expectAppGateRejection(/CREATE granted on schema public/),
  )
})

it('refuses capture when a guard trigger is disabled', async () => {
  await withAdminSql(
    'ALTER TABLE public."SourceStatementLine" DISABLE TRIGGER backoffice_source_statement_immutable',
    'ALTER TABLE public."SourceStatementLine" ENABLE TRIGGER backoffice_source_statement_immutable',
    () => expectAppGateRejection(/guard trigger SourceStatementLine\.backoffice_source_statement_immutable/),
  )
})

// Ownership mutations below capture the current owner (a plain identifier
// from pg_roles) and restore it in finally; none are ever left in place.
async function currentOwnerName(query: string): Promise<string> {
  const { rows } = await adminPg.query<{ owner: string }>(query)
  const owner = rows[0]?.owner
  if (!owner || !/^[a-z_][a-z0-9_]*$/.test(owner) || owner === APP_ROLE) {
    throw new Error(`Unexpected current owner ${owner ?? '(none)'}; refusing ownership mutation`)
  }
  return owner
}

it('refuses capture when backoffice_app owns a source table (owner rights ignore REVOKE)', async () => {
  const original = await currentOwnerName(
    `SELECT pg_get_userbyid(c.relowner) AS owner FROM pg_class c WHERE c.oid = to_regclass('public."SourceStatementBatch"')`,
  )
  await adminPg.query(`ALTER TABLE public."SourceStatementBatch" OWNER TO ${APP_ROLE}`)
  try {
    await expectAppGateRejection(/owns the database/)
  } finally {
    await adminPg.query(`ALTER TABLE public."SourceStatementBatch" OWNER TO ${original}`)
  }
})

it('refuses capture when backoffice_app owns a guard trigger function', async () => {
  const original = await currentOwnerName(
    `SELECT pg_get_userbyid(p.proowner) AS owner FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'backoffice_source_statement_immutable'`,
  )
  await adminPg.query(`ALTER FUNCTION public.backoffice_source_statement_immutable() OWNER TO ${APP_ROLE}`)
  try {
    await expectAppGateRejection(/unsafe guard trigger/)
  } finally {
    await adminPg.query(`ALTER FUNCTION public.backoffice_source_statement_immutable() OWNER TO ${original}`)
  }
})

it('refuses capture when backoffice_app owns the database', async () => {
  const { rows } = await adminPg.query<{ db: string; owner: string }>(
    `SELECT current_database() AS db, pg_get_userbyid(d.datdba) AS owner FROM pg_database d WHERE d.datname = current_database()`,
  )
  const { db, owner: original } = rows[0] ?? { db: '', owner: '' }
  if (!/^[a-z][a-z0-9_]*_test$/.test(db)
    || !/^[a-z_][a-z0-9_]*$/.test(original) || original === APP_ROLE) {
    throw new Error(`Unexpected database/owner ${db}/${original}; refusing ownership mutation`)
  }
  await adminPg.query(`ALTER DATABASE "${db}" OWNER TO ${APP_ROLE}`)
  try {
    await expectAppGateRejection(/owns the database/)
  } finally {
    await adminPg.query(`ALTER DATABASE "${db}" OWNER TO ${original}`)
  }
})
