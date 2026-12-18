import { randomUUID } from 'node:crypto'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db, owner, property } from './postgres-fixture'
import { createMonitor, dismissFinding, evaluateMonitorsForImport, getMonitor, updateMonitor } from './proactive-monitors'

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

describe('Monitor PATCH validation', () => {
  const now = new Date('2026-12-16T12:00:00Z')
  const future = '2026-12-23T12:00:00Z'

  it('rejects a foreign leaseId without changing the saved config', async () => {
    const f = await owner('property')
    const own = await property(f.userId, 'Oak')
    const other = await owner('property')
    const foreign = await property(other.userId, 'Pine')
    const monitor = await createMonitor(db, f.userId, {
      type: 'RENT_CHECK', config: { leaseId: own.lease.id, periodMonth: '2026-12' },
    })

    await expect(updateMonitor(db, f.userId, monitor.id, {
      config: { leaseId: foreign.lease.id, periodMonth: '2026-12' },
    }, now)).rejects.toMatchObject({ status: 404 })
    const saved = await db.proactiveMonitor.findUniqueOrThrow({ where: { id: monitor.id } })
    expect(saved.config).toEqual(monitor.config)
  })

  it('rejects RENT_CHECK config PATCHes for non-Property users', async () => {
    const f = await owner('property')
    const monitor = await createMonitor(db, f.userId, { type: 'RENT_CHECK', config: {} })
    await db.userPreference.update({ where: { userId: f.userId }, data: { businessType: 'personal' } })

    await expect(updateMonitor(db, f.userId, monitor.id, {
      config: { periodMonth: '2026-12' },
    }, now)).rejects.toMatchObject({ status: 409, code: 'BUSINESS_TYPE' })
  })

  it('rejects past, equal, null, and missing snooze dates', async () => {
    const f = await owner('personal')
    const monitor = await createMonitor(db, f.userId, {
      type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY' },
    })

    for (const snoozedUntil of ['2026-12-15T12:00:00Z', '2026-12-16T12:00:00Z', null]) {
      await expect(updateMonitor(db, f.userId, monitor.id, {
        status: 'SNOOZED', snoozedUntil,
      }, now)).rejects.toMatchObject({ status: 400 })
    }
    await expect(updateMonitor(db, f.userId, monitor.id, { status: 'SNOOZED' }, now))
      .rejects.toMatchObject({ status: 400 })
    expect(await db.proactiveMonitor.findUniqueOrThrow({ where: { id: monitor.id } }))
      .toMatchObject({ status: 'ACTIVE', snoozedUntil: null })
  })

  it('rejects a non-null snooze date while ACTIVE', async () => {
    const f = await owner('personal')
    const monitor = await createMonitor(db, f.userId, {
      type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY' },
    })

    await expect(updateMonitor(db, f.userId, monitor.id, {
      status: 'ACTIVE', snoozedUntil: future,
    }, now)).rejects.toMatchObject({ status: 400, message: 'Snooze date is only valid while SNOOZED.' })
  })

  it('clears an existing snooze when ACTIVE is patched without snoozedUntil', async () => {
    const f = await owner('personal')
    const monitor = await createMonitor(db, f.userId, {
      type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY' },
    })
    await updateMonitor(db, f.userId, monitor.id, { status: 'SNOOZED', snoozedUntil: future }, now)

    const resumed = await updateMonitor(db, f.userId, monitor.id, { status: 'ACTIVE' }, now)
    expect(resumed).toMatchObject({ status: 'ACTIVE', snoozedUntil: null })
  })

  it('does not dismiss a finding through another monitor', async () => {
    const f = await owner('personal')
    const monitor = await createMonitor(db, f.userId, {
      type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY' },
    })
    const other = await createMonitor(db, f.userId, {
      type: 'REVIEW_CADENCE', config: { cadence: 'QUARTERLY' },
    })
    const finding = await db.monitorFinding.create({ data: {
      monitorId: monitor.id, userId: f.userId, dedupKey: randomUUID(), summary: 'Finding', evidence: {},
    } })

    await expect(dismissFinding(db, f.userId, finding.id, other.id)).rejects.toMatchObject({ status: 404 })
    expect((await db.monitorFinding.findUniqueOrThrow({ where: { id: finding.id } })).dismissedAt).toBeNull()
    expect((await dismissFinding(db, f.userId, finding.id, monitor.id)).dismissedAt).toBeInstanceOf(Date)
  })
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

  it('keeps independent histories for interleaved accounts and periods, even with no observed gaps', async () => {
    const { userId, checking, account } = await owner('personal')
    const savings = await account('Savings')
    const december = await batchWithRow(checking.id, date)
    const november = await batchWithRow(checking.id, '2026-11-30')
    const other = await batchWithRow(savings.id, date)
    const monitor = await createMonitor(db, userId, { type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY' } })
    for (const batch of [december, november, other]) {
      expect((await evaluateMonitorsForImport(db, userId, batch.id, now)).findings).toBe(1)
    }
    const history = (await getMonitor(db, userId, monitor.id)).findings
    for (const batch of [december, other, november]) {
      expect((await evaluateMonitorsForImport(db, userId, batch.id, now)).findings).toBe(0)
    }
    expect((await getMonitor(db, userId, monitor.id)).findings).toEqual(history)
  })

  it('distinguishes unknown, partial, and changed interval bounds independently of account order', async () => {
    const { userId, checking, account, scope } = await owner('personal')
    const savings = await account('Savings')
    const batch = await batchWithRow(checking.id, date)
    const config = { questionText: 'Any missing statements?', accountIds: [checking.id, savings.id],
      periodStart: scope.periodStart, periodEnd: scope.periodEnd }
    const monitor = await createMonitor(db, userId, { type: 'SAVED_QUESTION', config })
    const evaluate = () => evaluateMonitorsForImport(db, userId, batch.id, now)
    expect((await evaluate()).findings).toBe(1)
    const header = await db.importStatementHeader.create({ data: {
      accountId: checking.id, importBatchId: batch.id, source: 'csv', currency: 'USD',
      periodStart: new Date('2026-12-16'), periodEnd: new Date(date),
    } })
    expect((await evaluate()).findings).toBe(1)
    await db.importStatementHeader.update({ where: { id: header.id }, data: { periodStart: new Date('2026-12-10') } })
    expect((await evaluate()).findings).toBe(1)
    await updateMonitor(db, userId, monitor.id, { config: { ...config, accountIds: [savings.id, checking.id] } })
    expect((await evaluate()).findings).toBe(0)
    await db.importStatementHeader.update({ where: { id: header.id }, data: { periodStart: new Date(scope.periodStart) } })
    expect((await evaluate()).findings).toBe(1)
    const { findings } = await getMonitor(db, userId, monitor.id)
    expect(findings.map(f => f.summary)).toEqual([
      expect.stringMatching(/declared by the source: Checking/),
      expect.stringMatching(/only part of the period: Checking/),
      expect.stringMatching(/only part of the period: Checking/),
      expect.stringMatching(/unknown/i),
    ])
  })

  it.each([
    { type: 'RENT_CHECK', config: {} },
    { type: 'SAVED_QUESTION', config: { questionText: 'Did rent arrive?' } },
    { type: 'REVIEW_CADENCE', config: { cadence: 'MONTHLY' } },
  ] as const)('$type appends immutable findings for C2-only status changes', async input => {
    const { userId, checking } = await owner(input.type === 'RENT_CHECK' ? 'property' : 'personal')
    if (input.type === 'RENT_CHECK') await property(userId, 'Oak')
    const batch = await batchWithRow(checking.id, date)
    const monitor = await createMonitor(db, userId, input)
    const evaluate = () => evaluateMonitorsForImport(db, userId, batch.id, now)
    const read = () => getMonitor(db, userId, monitor.id)
    type Monitor = Awaited<ReturnType<typeof read>>
    const close = await db.taxClose.create({ data: { userId, taxYear: 2026, accountIds: [checking.id] } })
    const statement = await db.statementPeriod.create({ data: {
      userId, closeId: close.id, accountId: checking.id, period: '2026-12',
      currency: 'USD', openingBalance: '0.00', closingBalance: '1200.00', status: 'RECONCILED',
    } })
    const facts = { accountId: checking.id, rowCountInPeriod: 1, hasZeroRowsInPeriod: false, hasTrailingGap: false }
    const check = (finding: Monitor['findings'][number], status: 'RECONCILED' | 'MISMATCHED') => {
      const tier = status === 'RECONCILED' ? 'reconciled' : 'mismatched'
      expect(finding.evidence).toMatchObject({
        period: `${date}..${date}`,
        coverage: [{ ...facts, statementIntervalTier: tier,
          statementInterval: { tier, source: 'statement-period' }, statementIntervalUnknown: false }],
      })
      expect(finding.summary).toMatch(status === 'RECONCILED' ? /bank reconciliation, owner attestation, or both/i : /mismatch/i)
      if (status === 'MISMATCHED') expect(finding.summary).not.toMatch(/complete|no gaps/i)
    }
    const append = async (before: Monitor, status: 'RECONCILED' | 'MISMATCHED') => {
      await db.statementPeriod.update({ where: { id: statement.id }, data: { status } })
      expect(await evaluate()).toEqual({ evaluated: 1, findings: 1, skipped: 0 })
      const after = await read()
      const [finding, ...prior] = after.findings
      expect(prior).toEqual(before.findings)
      expect(after.lastFindingHash).not.toBe(before.lastFindingHash)
      check(finding, status)
      return { after, finding }
    }

    expect(await evaluate()).toEqual({ evaluated: 1, findings: 1, skipped: 0 })
    const initial = await read()
    expect(initial.findings).toHaveLength(1)
    check(initial.findings[0], 'RECONCILED')
    await db.statementPeriod.update({ where: { id: statement.id }, data: { status: 'OWNER_ATTESTED' } })
    expect((await evaluate()).findings).toBe(0)

    const firstMismatch = await append(initial, 'MISMATCHED')
    const dismissed = await dismissFinding(db, userId, firstMismatch.finding.id)
    const beforeRetry = await read()
    expect(beforeRetry.findings).toContainEqual(dismissed)
    expect(await evaluate()).toEqual({ evaluated: 1, findings: 0, skipped: 0 })
    const retry = await read()
    expect(retry.findings).toEqual(beforeRetry.findings)
    expect(retry.findings).toContainEqual(dismissed)
    expect(retry.lastFindingHash).toBe(beforeRetry.lastFindingHash)

    const reconciled = await append(retry, 'RECONCILED')
    const returned = await append(reconciled.after, 'MISMATCHED')
    expect(returned.after.findings).toHaveLength(4)
    expect(returned.after.findings).toContainEqual(dismissed)
    expect(returned.finding.id).not.toBe(firstMismatch.finding.id)
    expect(returned.finding.dedupKey).not.toBe(firstMismatch.finding.dedupKey)
    expect(returned.finding.dismissedAt).toBeNull()
    expect(returned.after.lastFindingHash).toBe(firstMismatch.after.lastFindingHash)
    expect((await evaluate()).findings).toBe(0)
  })
})
