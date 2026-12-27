import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { db, owner } from './postgres-fixture'
import { getObservedCoverage } from './observed-coverage'
import { persistStatementHeader } from './statement-header'
import { statementIntervalCoverageEnabled } from './review-pilot'

afterAll(() => db.$disconnect())
afterAll(() => vi.unstubAllEnvs())
beforeEach(() => vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1'))
afterEach(() => vi.unstubAllEnvs())

async function row(f: { checking: { id: string }; base: object }, date: string, amount: string) {
  return db.transaction.create({ data: { accountId: f.checking.id, date: new Date(date), rawData: {},
    description: `Coverage ${date}`, amount, duplicateHash: randomUUID() } })
}

async function coverageFor(userId: string, scope: { accountIds: string[]; periodStart: string; periodEnd: string }) {
  const rows = await getObservedCoverage(db, userId, scope)
  return rows[0]
}

it('returns observed-only rows with no tier fields when the flag is off', async () => {
  const f = await owner('personal')
  await row(f, '2026-12-10', '-45.00')
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '0')
  expect(statementIntervalCoverageEnabled()).toBe(false)
  const coverage = await coverageFor(f.userId, f.scope)
  expect(coverage).toMatchObject({ rowCountInPeriod: 1, hasTrailingGap: true })
  // Flag off (Slice D1): tier/evidence fields are absent — never zero
  // counts that read as missing statements — and the basis is marked
  // unavailable instead.
  expect(coverage.evidenceBasisUnavailable).toBe(true)
  expect(coverage.statementEvidence).toBeUndefined()
  expect(coverage.statementIntervalTier).toBeUndefined()
  expect(coverage.statementInterval).toBeUndefined()
  expect(coverage.statementIntervalUnknown).toBeUndefined()
  expect(coverage.overlappingCloses).toBeUndefined()
})

it('proves each tier against real rows, marks missing evidence unknown, and never writes', async () => {
  const f = await owner('personal')
  const scope = { accountIds: [f.checking.id], periodStart: '2026-12-01', periodEnd: '2026-12-31' }
  // Early latest: a declared / reconciled interval absorbs the gap.
  await row(f, '2026-12-10', '-10.00')

  // observed + unknown: no header or statement evidence.
  expect(await coverageFor(f.userId, scope)).toMatchObject({
    statementIntervalTier: 'observed', statementInterval: null, statementIntervalUnknown: true,
  })

  // source-declared: statement header covers the scope.
  const batch = await db.importBatch.create({ data: { accountId: f.checking.id, filename: 'Dec.csv', rowCount: 1 } })
  await db.importStatementHeader.create({ data: { importBatchId: batch.id, accountId: f.checking.id,
    periodStart: new Date('2026-12-01'), periodEnd: new Date('2026-12-31'),
    currency: 'USD', declaredOpeningBalance: '1000.00', declaredClosingBalance: '2445.00',
    declaredTotals: { credits: 2000, debits: -555 }, source: 'csv' } })
  const declared = await coverageFor(f.userId, scope)
  expect(declared).toMatchObject({ statementIntervalTier: 'source-declared', statementIntervalUnknown: false,
    hasTrailingGap: true, // gap disclosed, absorbed by the declared interval
    statementInterval: { tier: 'source-declared', source: 'header', periodStart: '2026-12-01', periodEnd: '2026-12-31' } })

  // reconciled: a TaxClose StatementPeriod outranks the header. OWNER_ATTESTED
  // also reads as reconciled (genuine TaxClose attestation covers it).
  const close = await db.taxClose.create({ data: { userId: f.userId, taxYear: 2026, accountIds: [f.checking.id] } })
  await db.statementPeriod.create({ data: { userId: f.userId, closeId: close.id, accountId: f.checking.id,
    period: '2026-12', currency: 'USD', openingBalance: '1000.00', closingBalance: '2445.00', status: 'RECONCILED' } })
  const reconciled = await coverageFor(f.userId, scope)
  expect(reconciled).toMatchObject({ statementIntervalTier: 'reconciled',
    statementInterval: { source: 'statement-period', periodStart: '2026-12-01', periodEnd: '2026-12-31' } })
  // Canonical breakdown (Slice D1): one month, bank-reconciled, counted once.
  expect(reconciled.statementEvidence).toEqual({ months: 1, bankReconciled: 1, ownerAttested: 0, mismatched: 0, unresolved: 0 })
  expect(reconciled.overlappingCloses).toBeUndefined()

  // mismatched: a TaxClose mismatch is a hard negative, never masked.
  await db.statementPeriod.updateMany({ where: { closeId: close.id, period: '2026-12' }, data: { status: 'MISMATCHED' } })
  const mismatched = await coverageFor(f.userId, scope)
  expect(mismatched).toMatchObject({ statementIntervalTier: 'mismatched',
    statementInterval: { source: 'statement-period', periodStart: '2026-12-01', periodEnd: '2026-12-31' } })
  expect(mismatched.statementEvidence).toEqual({ months: 1, bankReconciled: 0, ownerAttested: 0, mismatched: 1, unresolved: 0 })
  // Single covering close: Review links straight to it.
  expect(mismatched.mismatchedClose).toMatchObject({ closeId: close.id, period: '2026-12', status: 'MISMATCHED' })

  // Read-only: nothing was written by the reads.
  expect(await db.transaction.count({ where: { accountId: f.checking.id } })).toBe(1)
  expect(await db.importStatementHeader.count({ where: { accountId: f.checking.id } })).toBe(1)
})

it('cannot mask an owned mismatch with a second close for the same month', async () => {
  const { userId, checking, scope } = await owner('personal')
  for (const status of ['MISMATCHED', 'RECONCILED'] as const) {
    const close = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: [checking.id] } })
    await db.statementPeriod.create({ data: {
      userId, closeId: close.id, accountId: checking.id, period: '2026-12',
      currency: 'USD', openingBalance: '100.00', closingBalance: '100.00', status,
    } })
  }

  // Keep the real owner/scope predicates but force both possible result orders.
  const findPeriods = db.statementPeriod.findMany.bind(db.statementPeriod)
  const periods = vi.spyOn(db.statementPeriod, 'findMany')
  const tiers = []
  try {
    for (const order of ['asc', 'desc'] as const) {
      periods.mockImplementationOnce(args => findPeriods({ ...args, orderBy: { status: order } }))
      tiers.push((await coverageFor(userId, scope)).statementIntervalTier)
    }
  } finally {
    periods.mockRestore()
  }
  expect(tiers).toEqual(['mismatched', 'mismatched'])
})

it('counts an attested-only month as owner-attested, never bank-reconciled, and surfaces same-status overlaps', async () => {
  const { userId, checking, scope } = await owner('personal')
  const attestedClose = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: [checking.id] } })
  await db.statementPeriod.create({ data: {
    userId, closeId: attestedClose.id, accountId: checking.id, period: '2026-12',
    currency: 'USD', openingBalance: '0.00', closingBalance: '0.00', status: 'OWNER_ATTESTED',
  } })

  const attested = await coverageFor(userId, scope)
  // Legacy tier preserved, but the breakdown keeps the basis honest.
  expect(attested.statementIntervalTier).toBe('reconciled')
  expect(attested.statementEvidence).toEqual({ months: 1, bankReconciled: 0, ownerAttested: 1, mismatched: 0, unresolved: 0 })

  // A second close covering the same month (even agreeing) is an overlap:
  // listed for owner choice, month still counted once (attested wins over
  // nothing here — both closes are attested/bank in turn below).
  const secondClose = await db.taxClose.create({ data: { userId, taxYear: 2027, accountIds: [checking.id] } })
  await db.statementPeriod.create({ data: {
    userId, closeId: secondClose.id, accountId: checking.id, period: '2026-12',
    currency: 'USD', openingBalance: '0.00', closingBalance: '0.00', status: 'OWNER_ATTESTED',
  } })
  const overlapped = await coverageFor(userId, scope)
  expect(overlapped.statementEvidence).toEqual({ months: 1, bankReconciled: 0, ownerAttested: 1, mismatched: 0, unresolved: 0 })
  expect(overlapped.overlappingCloses).toHaveLength(2)
  expect(new Set(overlapped.overlappingCloses?.map(c => c.closeId))).toEqual(new Set([attestedClose.id, secondClose.id]))

  // Foreign periods never surface as overlaps for this owner.
  expect((await coverageFor(userId, scope)).overlappingCloses?.every(c => c.period === '2026-12')).toBe(true)
})

it('leaves a partial header as observed with unknown=false (evidence, not coverage)', async () => {
  const f = await owner('personal')
  const scope = { accountIds: [f.checking.id], periodStart: '2026-12-01', periodEnd: '2026-12-31' }
  const batch = await db.importBatch.create({ data: { accountId: f.checking.id, filename: 'Partial.csv', rowCount: 1 } })
  await db.importStatementHeader.create({ data: { importBatchId: batch.id, accountId: f.checking.id,
    periodStart: new Date('2026-12-01'), periodEnd: new Date('2026-12-20'), currency: 'USD', source: 'csv' } })
  expect(await coverageFor(f.userId, scope)).toMatchObject({
    statementIntervalTier: 'observed', statementIntervalUnknown: false,
    statementInterval: { source: 'header', periodStart: '2026-12-01', periodEnd: '2026-12-20' },
  })
})

it('scopes evidence to the owner: foreign headers and periods do not upgrade', async () => {
  const f = await owner('personal')
  const foreign = await owner('personal')
  const scope = { accountIds: [f.checking.id], periodStart: '2026-12-01', periodEnd: '2026-12-31' }
  const foreignBatch = await db.importBatch.create({ data: { accountId: foreign.checking.id, filename: 'Foreign.csv', rowCount: 1 } })
  await db.importStatementHeader.create({ data: { importBatchId: foreignBatch.id, accountId: foreign.checking.id,
    periodStart: new Date('2026-12-01'), periodEnd: new Date('2026-12-31'), currency: 'USD', source: 'csv' } })
  const foreignClose = await db.taxClose.create({ data: { userId: foreign.userId, taxYear: 2026, accountIds: [foreign.checking.id] } })
  await db.statementPeriod.create({ data: { userId: foreign.userId, closeId: foreignClose.id, accountId: foreign.checking.id,
    period: '2026-12', currency: 'USD', openingBalance: '0.00', closingBalance: '0.00', status: 'RECONCILED' } })
  expect(await coverageFor(f.userId, scope)).toMatchObject({
    statementIntervalTier: 'observed', statementIntervalUnknown: true,
  })
})

it('persists a declared header idempotently, stores nothing dateless, writes nothing flag-off', async () => {
  const f = await owner('personal')
  const batch = await db.importBatch.create({ data: { accountId: f.checking.id, filename: 'C2.csv', rowCount: 2 } })
  const draft = { periodStart: '2026-12-01', periodEnd: '2026-12-31', declaredOpeningBalance: 1000,
    declaredClosingBalance: 2445, declaredTotals: { credits: 2000, debits: -555 } }
  const first = await persistStatementHeader(db, { importBatchId: batch.id, accountId: f.checking.id,
    currency: 'USD', source: 'csv', draft })
  expect(first).toMatchObject({ importBatchId: batch.id, accountId: f.checking.id, currency: 'USD', source: 'csv' })
  const second = await persistStatementHeader(db, { importBatchId: batch.id, accountId: f.checking.id,
    currency: 'USD', source: 'csv', draft })
  expect(second?.id).toBe(first?.id) // upsert by importBatchId, one row
  expect(await db.importStatementHeader.count({ where: { accountId: f.checking.id } })).toBe(1)

  // Totals-only (no complete period) persists nothing — unknown, never a guess.
  const dateless = await db.importBatch.create({ data: { accountId: f.checking.id, filename: 'TotalsOnly.csv', rowCount: 1 } })
  expect(await persistStatementHeader(db, { importBatchId: dateless.id, accountId: f.checking.id,
    currency: 'USD', source: 'csv', draft: { declaredTotals: { credits: 1, debits: -1 } } })).toBeNull()
  expect(await db.importStatementHeader.count({ where: { accountId: f.checking.id } })).toBe(1)

  // Malformed drafts fail closed.
  await expect(persistStatementHeader(db, { importBatchId: dateless.id, accountId: f.checking.id,
    currency: 'USD', source: 'csv', draft: { periodStart: '2026-12-31', periodEnd: '2026-12-01' } }))
    .rejects.toMatchObject({ status: 400, code: 'INVALID_REQUEST' })
  expect(await db.importStatementHeader.count({ where: { accountId: f.checking.id } })).toBe(1)

  // Flag off: helper is a no-op — zero writes.
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '0')
  const flaggedOff = await persistStatementHeader(db, { importBatchId: dateless.id, accountId: f.checking.id,
    currency: 'USD', source: 'csv', draft })
  expect(flaggedOff).toBeNull()
  expect(await db.importStatementHeader.count({ where: { accountId: f.checking.id } })).toBe(1)
})
