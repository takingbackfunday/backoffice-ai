import { randomUUID } from 'node:crypto'
import type { Prisma } from '@/generated/prisma/client'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db, owner } from './postgres-fixture'
import { getObservedCoverage } from './observed-coverage'
import { computeDedupKey, createMonitor, evaluateMonitorsForImport } from './proactive-monitors'
import { fingerprint, type Scope } from './scope'

// Only included by the guarded vitest.splits-postgres suite.
afterAll(() => db.$disconnect())

const date = '2026-12-31'
const now = new Date('2026-12-31T12:00:00Z')
const legacyEvaluatedAt = new Date('2026-12-31T10:00:00Z')
const dismissedAt = new Date('2026-12-31T11:00:00Z')
const legacySummary = 'Legacy review reminder — preserved verbatim'
type LegacyCoverage = 'c2' | 'stage-b' | 'missing'

async function seedLegacy(kind: LegacyCoverage = 'c2') {
  const f = await owner('personal')
  const batch = await db.importBatch.create({ data: { accountId: f.checking.id, filename: 'Dec.csv', rowCount: 1 } })
  await db.transaction.create({ data: {
    accountId: f.checking.id, importBatchId: batch.id, date: new Date(date), rawData: {},
    description: 'Final-day row', amount: '10.00', duplicateHash: randomUUID(),
  } })
  const created = await createMonitor(db, f.userId, { type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY' } })
  const scope: Scope = { accountIds: [f.checking.id], periodStart: date, periodEnd: date }
  const period = `${date}..${date}`

  if (kind === 'stage-b') vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '0')
  const coverage = await getObservedCoverage(db, f.userId, scope)
  vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
  expect(coverage).toMatchObject([{ rowCountInPeriod: 1, hasZeroRowsInPeriod: false, hasTrailingGap: false }])

  const oldHash = fingerprint({ type: created.type, period, gaps: [] })
  const evidence = { kind: 'cadence', period, scope, ...(kind === 'missing' ? {} : { coverage }) }
  const legacy = await db.monitorFinding.create({ data: {
    monitorId: created.id, userId: f.userId, dedupKey: computeDedupKey(created.id, period, oldHash),
    summary: legacySummary, evidence: evidence as unknown as Prisma.InputJsonValue,
    createdAt: legacyEvaluatedAt, dismissedAt,
  } })
  const monitor = await db.proactiveMonitor.update({ where: { id: created.id }, data: {
    lastEvaluatedAt: legacyEvaluatedAt, lastFindingHash: oldHash,
  } })
  return { ...f, batch, monitor, scope, period, coverage, legacy, oldHash }
}

const findingsFor = (userId: string) => db.monitorFinding.findMany({
  where: { userId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
})

describe('legacy REVIEW_CADENCE findings', () => {
  beforeEach(() => {
    vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
    vi.useFakeTimers({ now, toFake: ['Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('does not re-alert for matching C2 evidence after account metadata drift', async () => {
    const f = await seedLegacy()
    expect(f.legacy.evidence).toMatchObject({ coverage: [{
      statementIntervalTier: 'observed', statementInterval: null, statementIntervalUnknown: true,
    }] })
    await db.account.update({ where: { id: f.checking.id }, data: {
      name: 'Renamed checking', lastImportAt: new Date('2026-12-31T11:30:00Z'),
    } })

    expect(await evaluateMonitorsForImport(db, f.userId, f.batch.id, now))
      .toEqual({ evaluated: 1, findings: 0, skipped: 0 })
    expect(await findingsFor(f.userId)).toEqual([f.legacy])
  })

  it('appends one undismissed finding for different statement evidence without rewriting the legacy row', async () => {
    const f = await seedLegacy()
    await db.importStatementHeader.create({ data: {
      importBatchId: f.batch.id, accountId: f.checking.id,
      periodStart: new Date(date), periodEnd: new Date(date), currency: 'USD', source: 'csv',
    } })
    const current = await getObservedCoverage(db, f.userId, f.scope)
    expect(current[0]).toMatchObject({ statementIntervalTier: 'source-declared', statementIntervalUnknown: false })
    const gaps = current.filter(c => c.hasZeroRowsInPeriod || c.hasTrailingGap).map(c => c.accountId)
    expect(fingerprint({ type: f.monitor.type, period: f.period, gaps })).toBe(f.oldHash)

    expect(await evaluateMonitorsForImport(db, f.userId, f.batch.id, now))
      .toEqual({ evaluated: 1, findings: 1, skipped: 0 })
    const findings = await findingsFor(f.userId)
    expect(findings).toHaveLength(2)
    expect(findings.find(row => row.id === f.legacy.id)).toEqual(f.legacy)
    expect(findings.find(row => row.id !== f.legacy.id)).toMatchObject({
      monitorId: f.monitor.id, userId: f.userId, dismissedAt: null,
    })
  })

  it.each([
    { kind: 'missing', label: 'no coverage array' },
    { kind: 'stage-b', label: 'no C2 fields' },
  ] as const)('creates one fresh finding when legacy evidence has $label; unchanged retries do not repeat', async ({ kind }) => {
    const f = await seedLegacy(kind)
    if (kind === 'missing') expect(f.legacy.evidence).not.toHaveProperty('coverage')
    else expect(f.coverage[0].statementIntervalTier).toBeUndefined()
    expect((await getObservedCoverage(db, f.userId, f.scope))[0].statementIntervalTier).toBe('observed')

    expect(await evaluateMonitorsForImport(db, f.userId, f.batch.id, now))
      .toEqual({ evaluated: 1, findings: 1, skipped: 0 })
    const afterFirst = await findingsFor(f.userId)
    expect(afterFirst).toHaveLength(2)
    expect(afterFirst).toContainEqual(f.legacy)
    expect(afterFirst.find(row => row.id !== f.legacy.id)).toMatchObject({ dismissedAt: null })

    expect(await evaluateMonitorsForImport(db, f.userId, f.batch.id, now))
      .toEqual({ evaluated: 1, findings: 0, skipped: 0 })
    expect(await findingsFor(f.userId)).toEqual(afterFirst)
  })

  it('records a fresh undismissed finding when a dismissed legacy state changes and returns (A -> B -> A)', async () => {
    const f = await seedLegacy('c2')
    const header = await db.importStatementHeader.create({ data: {
      importBatchId: f.batch.id, accountId: f.checking.id,
      periodStart: new Date(date), periodEnd: new Date(date), currency: 'USD', source: 'csv',
    } })
    expect(await evaluateMonitorsForImport(db, f.userId, f.batch.id, now))
      .toEqual({ evaluated: 1, findings: 1, skipped: 0 })

    // Removing the header returns coverage to observed + unknown (legacy state A).
    await db.importStatementHeader.delete({ where: { id: header.id } })
    expect(await evaluateMonitorsForImport(db, f.userId, f.batch.id, now))
      .toEqual({ evaluated: 1, findings: 1, skipped: 0 })
    const all = await findingsFor(f.userId)
    expect(all).toHaveLength(3)
    expect(all[0]).toEqual(f.legacy)
    expect(all[2].id).not.toBe(f.legacy.id)
    expect(all[2].dedupKey).not.toBe(f.legacy.dedupKey)
    expect(all[2].dismissedAt).toBeNull()

    expect(await evaluateMonitorsForImport(db, f.userId, f.batch.id, now))
      .toEqual({ evaluated: 1, findings: 0, skipped: 0 })
  })

  it('does not re-alert for a Stage-B legacy finding while C2 is off or for unchanged skipped findings', async () => {
    const f = await seedLegacy('stage-b')
    vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '0')
    expect(await evaluateMonitorsForImport(db, f.userId, f.batch.id, now))
      .toEqual({ evaluated: 1, findings: 0, skipped: 0 })
    expect(await findingsFor(f.userId)).toEqual([f.legacy])

    const prop = await owner('property')
    const batch = await db.importBatch.create({ data: { accountId: prop.checking.id, filename: 'Rent.csv', rowCount: 1 } })
    await db.transaction.create({ data: {
      accountId: prop.checking.id, importBatchId: batch.id, date: new Date(date), rawData: {},
      description: 'Rent', amount: '1200.00', duplicateHash: randomUUID(),
    } })
    await createMonitor(db, prop.userId, { type: 'RENT_CHECK', config: {} })
    await db.userPreference.update({ where: { userId: prop.userId }, data: { businessType: 'personal' } })
    expect(await evaluateMonitorsForImport(db, prop.userId, batch.id, now))
      .toEqual({ evaluated: 1, findings: 1, skipped: 0 })
    expect(await evaluateMonitorsForImport(db, prop.userId, batch.id, now))
      .toEqual({ evaluated: 1, findings: 0, skipped: 0 })
  })
})
