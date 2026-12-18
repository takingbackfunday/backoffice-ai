import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db, owner, property } from './postgres-fixture'
import { createMonitor, dismissFinding, evaluateMonitorsForImport, getMonitor } from './proactive-monitors'

afterAll(() => db.$disconnect())

async function batchWithRow(checkingId: string, date: string) {
  const batch = await db.importBatch.create({ data: { accountId: checkingId, filename: 'Dec.csv', rowCount: 1 } })
  await db.transaction.create({
    data: { accountId: checkingId, importBatchId: batch.id, date: new Date(date),
      rawData: {}, description: 'Security deposit', amount: '1200.00', duplicateHash: randomUUID() },
  })
  return batch
}

it('T12: opt-in rent check evaluates on import and surfaces one finding into /review', async () => {
  const f = await owner('property')
  const p = await property(f.userId, 'Oak')
  await db.transaction.updateMany({ where: { accountId: f.checking.id }, data: { workspaceId: p.project.id } })
  const batch = await batchWithRow(f.checking.id, '2026-12-01')
  await createMonitor(db, f.userId, { type: 'RENT_CHECK', config: { periodMonth: '2026-12' } })

  const result = await evaluateMonitorsForImport(db, f.userId, batch.id, new Date('2026-12-16T12:00:00Z'))
  expect(result).toMatchObject({ evaluated: 1, findings: 1, skipped: 0 })

  const findings = await db.monitorFinding.findMany({ where: { userId: f.userId } })
  expect(findings).toHaveLength(1)
  expect(findings[0].summary).toMatch(/Rent check/)
  const evidence = findings[0].evidence as { kind: string; status: string }
  expect(evidence.kind).toBe('rent')
  expect(typeof evidence.status).toBe('string')

  // T27: repeat import with identical facts creates no duplicate.
  const again = await evaluateMonitorsForImport(db, f.userId, batch.id, new Date('2026-12-16T12:00:00Z'))
  expect(again).toMatchObject({ evaluated: 1, findings: 0 })
  expect(await db.monitorFinding.count({ where: { userId: f.userId } })).toBe(1)

  // A retry still records the evaluation without rewriting a dismissed finding.
  const dismissed = await dismissFinding(db, f.userId, findings[0].id)
  const retryAt = new Date('2026-12-17T12:00:00Z')
  const retry = await evaluateMonitorsForImport(db, f.userId, batch.id, retryAt)
  expect(retry).toEqual({ evaluated: 1, findings: 0, skipped: 0 })
  expect(await db.monitorFinding.findMany({ where: { userId: f.userId } })).toEqual([dismissed])
  const monitor = await db.proactiveMonitor.findUniqueOrThrow({ where: { id: dismissed.monitorId } })
  expect(monitor.lastEvaluatedAt).toEqual(retryAt)

  // No financial writes, no messages (HA-H8): payments/deposits/messages stay at zero.
  expect(await db.invoicePayment.count({ where: { invoiceId: p.invoice.id } })).toBe(0)
  expect(await db.securityDepositEvent.count({ where: { userId: f.userId } })).toBe(0)
})

it('T18: saved question is evaluated on next upload via observed coverage', async () => {
  const f = await owner('personal')
  const batch = await batchWithRow(f.checking.id, '2026-12-10')
  await createMonitor(db, f.userId, { type: 'SAVED_QUESTION', config: { questionText: 'Did December rent arrive?' } })

  const result = await evaluateMonitorsForImport(db, f.userId, batch.id, new Date('2026-12-16T12:00:00Z'))
  expect(result).toMatchObject({ evaluated: 1, findings: 1 })

  const findings = await db.monitorFinding.findMany({ where: { userId: f.userId } })
  expect(findings[0].summary).toMatch(/Saved question/)
  const evidence = findings[0].evidence as { questionText: string }
  expect(evidence.questionText).toBe('Did December rent arrive?')
})

it('T24: paused, dismissed, and snoozed monitors are skipped without findings', async () => {
  const f = await owner('personal')
  const batch = await batchWithRow(f.checking.id, '2026-12-10')
  const paused = await createMonitor(db, f.userId, { type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY' } })
  await db.proactiveMonitor.update({ where: { id: paused.id }, data: { status: 'PAUSED' } })
  const dismissed = await createMonitor(db, f.userId, { type: 'REVIEW_CADENCE', config: { cadence: 'QUARTERLY' } })
  await db.proactiveMonitor.update({ where: { id: dismissed.id }, data: { status: 'DISMISSED' } })
  const snoozed = await createMonitor(db, f.userId, { type: 'SAVED_QUESTION', config: { questionText: 'Later?' } })
  await db.proactiveMonitor.update({ where: { id: snoozed.id },
    data: { status: 'SNOOZED', snoozedUntil: new Date('2027-01-15T12:00:00Z') } })

  const result = await evaluateMonitorsForImport(db, f.userId, batch.id, new Date('2026-12-16T12:00:00Z'))
  expect(result).toMatchObject({ evaluated: 0, findings: 0, skipped: 3 })
  expect(await db.monitorFinding.count({ where: { userId: f.userId } })).toBe(0)

  // Expired snooze re-enables the monitor.
  const after = await evaluateMonitorsForImport(db, f.userId, batch.id, new Date('2027-02-01T12:00:00Z'))
  expect(after).toMatchObject({ evaluated: 1, findings: 1, skipped: 2 })
})

describe('Monitor findings with statement interval coverage enabled', () => {
  const date = '2026-12-31'
  const now = new Date('2026-12-31T12:00:00Z')

  beforeEach(() => {
    vi.stubEnv('STATEMENT_INTERVAL_COVERAGE_ENABLED', '1')
    // Keep the coverage horizon and rent status fixed without faking driver timers.
    vi.useFakeTimers({ now, toFake: ['Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('does not claim complete coverage from a final-day transaction without statement evidence', async () => {
    const { userId, checking } = await owner('personal')
    const batch = await batchWithRow(checking.id, date)
    const monitor = await createMonitor(db, userId, { type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY' } })
    await evaluateMonitorsForImport(db, userId, batch.id, now)
    const [finding] = (await getMonitor(db, userId, monitor.id)).findings
    expect(finding.evidence).toMatchObject({
      period: `${date}..${date}`,
      coverage: [{
        rowCountInPeriod: 1, hasZeroRowsInPeriod: false, hasTrailingGap: false,
        statementIntervalTier: 'observed', statementInterval: null, statementIntervalUnknown: true,
      }],
    })
    expect(finding.summary).not.toMatch(/complete|no gaps/i)
    expect(finding.summary).toMatch(/unknown/i)
  })

  it('surfaces a Tax Close mismatch in rent, saved-question and cadence findings even without a row gap', async () => {
    const { userId, checking } = await owner('property')
    await property(userId, 'Oak')
    const batch = await batchWithRow(checking.id, date)
    await createMonitor(db, userId, { type: 'RENT_CHECK', config: {} })
    await createMonitor(db, userId, { type: 'SAVED_QUESTION', config: { questionText: 'Did rent arrive?' } })
    await createMonitor(db, userId, { type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY' } })
    const close = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: [checking.id] } })
    await db.statementPeriod.create({ data: {
      userId, closeId: close.id, accountId: checking.id, period: '2026-12',
      currency: 'USD', openingBalance: '0.00', closingBalance: '1300.00', status: 'MISMATCHED',
    } })
    expect(await evaluateMonitorsForImport(db, userId, batch.id, now)).toEqual({ evaluated: 3, findings: 3, skipped: 0 })
    const findings = await db.monitorFinding.findMany({ where: { userId } })
    expect(findings).toHaveLength(3)
    for (const finding of findings) {
      expect(finding.evidence).toMatchObject({ coverage: [{ statementIntervalTier: 'mismatched', hasTrailingGap: false }] })
      expect(finding.summary).toMatch(/mismatch/i)
      expect(finding.summary).not.toMatch(/complete|no gaps/i)
    }
  })
})
