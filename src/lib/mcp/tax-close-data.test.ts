import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { summarizeTaxClose, taxCloseEnabled, statementAttestationEnabled, createTaxCloseSchema, listTaxClosesSchema, listCloseTransactionsSchema, proposeCloseMovementsSchema, listCloseSnapshotsSchema, listCloseUnresolvedItemsSchema, triageTaxCloseScopeSchema, updateTaxCloseSchema, getStatementPeriodDetailSchema, applyMovementMatchSchema, attestStatementPeriodSchema, bulkAttestZeroActivityPeriodsSchema } from './tax-close-data'
import { TaxCloseReport } from '@/lib/tax-close/report'

const report: TaxCloseReport = {
  closeId: 'close-1',
  taxYear: 2025,
  workspaceId: 'prop-a',
  generatedAt: '2025-12-01T00:00:00.000Z',
  reconciliation: {
    closeId: 'close-1', taxYear: 2025, workspaceId: 'prop-a', status: 'DRAFT',
    periods: [{ periodId: 'p1', accountId: 'acct-1', period: '2025-01', currency: 'USD', status: 'reconciled' }],
    counts: { unverified: 0, reconciled: 1, owner_attested: 0, needs_review: 0, mismatched: 0 },
  },
  bridge: {
    buckets: {
      candidate: { inflowCents: 50_000, outflowCents: 20_000, netCents: 30_000, count: 2 },
      excluded: { inflowCents: 54_000, outflowCents: 0, netCents: 54_000, count: 2 },
      unresolved: { inflowCents: 0, outflowCents: 5_000, netCents: -5_000, count: 1 },
    },
    candidateIncomeCents: 50_000, candidateExpenseCents: 20_000,
    grossNetCents: 79_000, accountedNetCents: 79_000, unresolvedNetCents: -5_000,
    ties: true, violations: [],
  },
  propertyTotals: [{ workspaceId: 'prop-a', rentIncomeCents: 260_000, expenseCents: 0, refundableDepositCents: 34_000 }],
  depositBalances: [{ depositRef: 'dep-1', deltaCents: 34_000 }],
  candidateTaxLines: { rentIncomeCents: 50_000, expenseCents: 20_000 },
  scheduleE: { disclaimer: 'Candidate Schedule E workpaper', properties: [], sharedOverhead: null },
  unresolvedItems: [{ transactionId: 'tx-1', amountCents: -5_000, reason: 'no allocation set' }],
  allocationVersions: { 'tx-2940': 2 },
}

afterEach(() => { delete process.env.MCP_TAX_CLOSE_ENABLED; delete process.env.MCP_STATEMENT_ATTESTATION_ENABLED })

describe('taxCloseEnabled', () => {
  it('is off unless MCP_TAX_CLOSE_ENABLED=1', () => {
    expect(taxCloseEnabled()).toBe(false)
    process.env.MCP_TAX_CLOSE_ENABLED = '1'
    expect(taxCloseEnabled()).toBe(true)
  })
})

describe('statementAttestationEnabled (Phase C)', () => {
  it('is dark unless both the tax-close and attestation flags are 1', () => {
    expect(statementAttestationEnabled()).toBe(false)
    process.env.MCP_STATEMENT_ATTESTATION_ENABLED = '1'
    expect(statementAttestationEnabled()).toBe(false)
    process.env.MCP_TAX_CLOSE_ENABLED = '1'
    expect(statementAttestationEnabled()).toBe(true)
    process.env.MCP_STATEMENT_ATTESTATION_ENABLED = '0'
    expect(statementAttestationEnabled()).toBe(false)
  })

  it('bounds attestation inputs and restricts bulk kinds', () => {
    expect(attestStatementPeriodSchema.safeParse({ periodId: 'p1', kind: 'ZERO_ACTIVITY', note: 'No activity this month' }).success).toBe(true)
    expect(attestStatementPeriodSchema.safeParse({
      periodId: 'p1', kind: 'BALANCE_DECLARED', openingBalanceCents: 0, closingBalanceCents: 100, note: 'From statement',
    }).success).toBe(true)
    expect(attestStatementPeriodSchema.safeParse({ periodId: 'p1', kind: 'BALANCE_DECLARED', note: 'x' }).success).toBe(false)
    expect(attestStatementPeriodSchema.safeParse({ periodId: 'p1', kind: 'RECONCILED', note: 'nope nope' }).success).toBe(false)
    expect(attestStatementPeriodSchema.safeParse({ periodId: 'p1', kind: 'ZERO_ACTIVITY', note: 'ok note', userId: 'other' }).success).toBe(false)
    expect(bulkAttestZeroActivityPeriodsSchema.safeParse({ closeId: 'c1', accountIds: ['a1'], kind: 'CLOSED_ACCOUNT', note: 'Closed in 2024' }).success).toBe(true)
    expect(bulkAttestZeroActivityPeriodsSchema.safeParse({ closeId: 'c1', accountIds: ['a1'], kind: 'BALANCE_DECLARED', note: 'Closed in 2024' }).success).toBe(false)
    expect(bulkAttestZeroActivityPeriodsSchema.safeParse({
      closeId: 'c1', accountIds: Array.from({ length: 51 }, (_, i) => `a${i}`), kind: 'ZERO_ACTIVITY', note: 'Closed in 2024',
    }).success).toBe(false)
  })
})

describe('summarizeTaxClose', () => {
  it('passes through the report and counts unresolved items', () => {
    const summary = summarizeTaxClose(report)
    expect(summary.closeId).toBe('close-1')
    expect(summary.unresolvedCount).toBe(1)
    expect(summary.candidateTaxLines).toEqual({ rentIncomeCents: 50_000, expenseCents: 20_000 })
    expect(summary.bridge.ties).toBe(true)
  })

  it('caps the visible unresolved items without hiding the true count', () => {
    const many = { ...report, unresolvedItems: Array.from({ length: 150 }, (_, i) => ({ transactionId: `tx-${i}`, amountCents: -100, reason: 'no allocation set' })) }
    const summary = summarizeTaxClose(many)
    expect(summary.unresolvedItems).toHaveLength(100)
    expect(summary.unresolvedCount).toBe(150)
  })
})

describe('createTaxCloseSchema', () => {
  it('accepts an owner-level 2025 close over many accounts', () => {
    const parsed = createTaxCloseSchema.safeParse({ taxYear: 2025, workspaceId: null, filingOwner: null, accountIds: ['acct-1', 'acct-2'] })
    expect(parsed.success).toBe(true)
  })

  it('rejects a non-four-digit year, empty accounts, and unknown keys', () => {
    expect(createTaxCloseSchema.safeParse({ taxYear: 999, accountIds: ['acct-1'] }).success).toBe(false)
    expect(createTaxCloseSchema.safeParse({ taxYear: 2025, accountIds: [] }).success).toBe(false)
    expect(createTaxCloseSchema.safeParse({ taxYear: 2025, accountIds: ['acct-1'], userId: 'another-user' }).success).toBe(false)
  })
})

describe('listTaxClosesSchema', () => {
  it('accepts only an empty object', () => {
    expect(listTaxClosesSchema.safeParse({}).success).toBe(true)
    expect(listTaxClosesSchema.safeParse({ userId: 'another-user' }).success).toBe(false)
  })
})

describe('close read schemas', () => {
  it('bounds listCloseTransactions limit and rejects unknown keys', () => {
    expect(listCloseTransactionsSchema.safeParse({ closeId: 'close-1' }).success).toBe(true)
    expect(listCloseTransactionsSchema.safeParse({ closeId: 'close-1', limit: 500 }).success).toBe(true)
    expect(listCloseTransactionsSchema.safeParse({ closeId: 'close-1', limit: 501 }).success).toBe(false)
    expect(listCloseTransactionsSchema.safeParse({ closeId: 'close-1', limit: 0 }).success).toBe(false)
    expect(listCloseTransactionsSchema.safeParse({ closeId: 'close-1', userId: 'another-user' }).success).toBe(false)
    expect(listCloseTransactionsSchema.safeParse({ closeId: 'close-1', offset: 1000, allocationState: 'unresolved' }).success).toBe(true)
    expect(listCloseTransactionsSchema.safeParse({ closeId: 'close-1', offset: -1 }).success).toBe(false)
    expect(listCloseTransactionsSchema.safeParse({ closeId: 'close-1', allocationState: 'stale' }).success).toBe(false)
  })

  it('bounds triage and unresolved-items reads', () => {
    expect(triageTaxCloseScopeSchema.safeParse({ taxYear: 2025 }).success).toBe(true)
    expect(triageTaxCloseScopeSchema.safeParse({ taxYear: 999 }).success).toBe(false)
    expect(triageTaxCloseScopeSchema.safeParse({ taxYear: 2025, closeId: 'close-1' }).success).toBe(false)
    expect(listCloseUnresolvedItemsSchema.safeParse({ closeId: 'close-1', limit: 500, offset: 0 }).success).toBe(true)
    expect(listCloseUnresolvedItemsSchema.safeParse({ closeId: 'close-1', limit: 501 }).success).toBe(false)
    expect(listCloseUnresolvedItemsSchema.safeParse({ closeId: 'close-1', userId: 'another-user' }).success).toBe(false)
  })

  it('bounds updateTaxClose CAS and scope fields', () => {
    const base = { closeId: 'close-1', expectedUpdatedAt: '2025-01-01T00:00:00.000Z' }
    expect(updateTaxCloseSchema.safeParse(base).success).toBe(true)
    expect(updateTaxCloseSchema.safeParse({ ...base, filingOwner: 'Owner', workspaceId: null, accountIds: ['a'] }).success).toBe(true)
    expect(updateTaxCloseSchema.safeParse({ closeId: 'close-1' }).success).toBe(false)
    expect(updateTaxCloseSchema.safeParse({ ...base, expectedUpdatedAt: '2025-01-01T00:00:00Z' }).success).toBe(false)
    expect(updateTaxCloseSchema.safeParse({ ...base, accountIds: [] }).success).toBe(false)
    expect(updateTaxCloseSchema.safeParse({ ...base, filingOwner: '   ' }).success).toBe(false)
    expect(updateTaxCloseSchema.safeParse({ ...base, propertyOwners: { ws: 'Owner' } }).success).toBe(true)
    expect(updateTaxCloseSchema.safeParse({ ...base, propertyOwners: null }).success).toBe(true)
    expect(updateTaxCloseSchema.safeParse({ ...base, propertyOwners: {} }).success).toBe(true)
    expect(updateTaxCloseSchema.safeParse({ ...base, propertyOwners: { ws: '   ' } }).success).toBe(false)
    expect(updateTaxCloseSchema.safeParse({ ...base, propertyOwners: { ws: 'x'.repeat(201) } }).success).toBe(false)
    expect(createTaxCloseSchema.safeParse({ taxYear: 2025, accountIds: ['a'], propertyOwners: { ws: 'Owner' } }).success).toBe(true)
    expect(createTaxCloseSchema.safeParse({ taxYear: 2025, accountIds: ['a'], propertyOwners: { ws: ' ' } }).success).toBe(false)
    expect(updateTaxCloseSchema.safeParse({ ...base, userId: 'another-user' }).success).toBe(false)
  })

  it('bounds proposeCloseMovements windowDays to 1-60', () => {
    expect(proposeCloseMovementsSchema.safeParse({ closeId: 'close-1' }).success).toBe(true)
    expect(proposeCloseMovementsSchema.safeParse({ closeId: 'close-1', windowDays: 60 }).success).toBe(true)
    expect(proposeCloseMovementsSchema.safeParse({ closeId: 'close-1', windowDays: 61 }).success).toBe(false)
    expect(proposeCloseMovementsSchema.safeParse({ closeId: 'close-1', windowDays: 0 }).success).toBe(false)
    expect(proposeCloseMovementsSchema.safeParse({ closeId: 'close-1', includeMatched: true }).success).toBe(true)
    expect(proposeCloseMovementsSchema.safeParse({ closeId: 'close-1', includeMatched: 'yes' }).success).toBe(false)
  })

  it('accepts only closeId/periodId for snapshot and period reads', () => {
    expect(listCloseSnapshotsSchema.safeParse({ closeId: 'close-1' }).success).toBe(true)
    expect(listCloseSnapshotsSchema.safeParse({ closeId: 'close-1', userId: 'another-user' }).success).toBe(false)
    expect(getStatementPeriodDetailSchema.safeParse({ periodId: 'period-1' }).success).toBe(true)
    expect(getStatementPeriodDetailSchema.safeParse({ periodId: 'period-1', closeId: 'close-1' }).success).toBe(false)
  })
})

describe('applyMovementMatchSchema', () => {
  it('accepts a transfer match and rejects invalid legs/amounts', () => {
    const base = { closeId: 'close-1', expectedUpdatedAt: '2025-01-10T00:00:00.000Z', kind: 'TRANSFER' as const, fromTransactionId: 'tx-a', toTransactionId: 'tx-b', matchedCents: 50000, idempotencyKey: 'key-1' }
    expect(applyMovementMatchSchema.safeParse(base).success).toBe(true)
    const { expectedUpdatedAt: _omitted, ...withoutRevision } = base
    expect(applyMovementMatchSchema.safeParse(withoutRevision).success).toBe(true)
    expect(applyMovementMatchSchema.safeParse({ ...base, expectedUpdatedAt: '2025-01-10' }).success).toBe(false)
    expect(applyMovementMatchSchema.safeParse({ ...base, matchedCents: 0 }).success).toBe(false)
    expect(applyMovementMatchSchema.safeParse({ ...base, kind: 'UNKNOWN' }).success).toBe(false)
    expect(applyMovementMatchSchema.safeParse({ ...base, idempotencyKey: '' }).success).toBe(false)
    expect(applyMovementMatchSchema.safeParse({ ...base, userId: 'another-user' }).success).toBe(false)
  })
})
