/**
 * Synthetic H1 tests: forward-only EXPENSE classified-line evidence, partial
 * split withholding, ownership checks at the loader boundary, and legacy
 * snapshot/hash compatibility. Pure + in-memory loader doubles only.
 */

import { describe, expect, it, vi } from 'vitest'
import { hashCanonical } from '@/lib/tax-close/snapshot'
import { normalizeProjectFields } from '@/lib/project-aliases'
import { classifyRows } from './classify'
import { buildStatementsPreview, type StatementsEngineInput } from './preview'
import { loadStatementInputs } from './load'
import { withheldLineEvidence, withholdOutOfScopeSplitEvidence } from './evidence'
import type { ClassifiedLine, StatementRowInput } from './types'

const EXPENSE_CATEGORY: NonNullable<StatementRowInput['category']> = {
  id: 'cat-repairs', name: 'Repairs', statementRole: null,
  groupId: 'grp-repairs', groupName: 'Repairs & maintenance', groupTaxType: 'expense',
}
const OTHER_EXPENSE_CATEGORY: NonNullable<StatementRowInput['category']> = {
  id: 'cat-supplies', name: 'Supplies', statementRole: null,
  groupId: 'grp-supplies', groupName: 'Supplies', groupTaxType: 'expense',
}

function row(over: Partial<StatementRowInput> & { projectId?: string } = {}): StatementRowInput {
  return normalizeProjectFields({
    transactionId: 'tx-1', lineId: 'tx-1', splitId: null, accountId: 'acc-1',
    date: '2026-02-10', amountCents: -10_000, description: 'Hardware store', category: EXPENSE_CATEGORY,
    legacyLabel: null, projectId: 'proj-biz', ...over,
  }, 'legacy') as StatementRowInput
}

const evidenceInput = (over: Partial<NonNullable<StatementRowInput['evidence']>> = {}) => ({
  payee: { id: 'pay-1', name: 'Ace Hardware' },
  receiptIds: ['r-2', 'r-1'],
  billId: 'bill-1', billNumber: 'INV-9', workOrderId: 'wo-1',
  parentSplitCount: 0,
  ...over,
})

const sumExpenses = (lines: ClassifiedLine[]) => lines.filter(l => l.bucket === 'EXPENSE').reduce((s, l) => s + l.amountCents, 0)

describe('H1 expense classified-line evidence (pure)', () => {
  it('attaches owned references to unsplit EXPENSE lines and never to other buckets', () => {
    const result = classifyRows({
      rows: [
        row({ evidence: evidenceInput({ receiptIds: ['r-2', 'r-1', 'r-2'] }) }),
        row({ transactionId: 'tx-rev', lineId: 'tx-rev', amountCents: 50_000, category: { ...EXPENSE_CATEGORY, id: 'c2', groupId: 'g-inc', groupName: 'Rent', groupTaxType: 'income' }, evidence: evidenceInput() }),
        row({ transactionId: 'tx-unc', lineId: 'tx-unc', amountCents: -3_000, category: null, evidence: evidenceInput() }),
      ],
    })
    expect(result.ties).toBe(true)
    expect(result.bucketTotals.EXPENSE).toBe(-10_000)
    expect(result.bucketTotals.REVENUE).toBe(50_000)
    expect(result.bucketTotals.UNCLASSIFIED).toBe(-3_000)
    const expense = result.lines.find(l => l.bucket === 'EXPENSE')!
    expect(expense.evidence).toEqual({
      description: 'Hardware store',
      payee: { id: 'pay-1', name: 'Ace Hardware' },
      receiptIds: ['r-1', 'r-2'],
      billId: 'bill-1', billNumber: 'INV-9', workOrderId: 'wo-1',
    })
    for (const line of result.lines.filter(l => l.bucket !== 'EXPENSE')) {
      expect(line).not.toHaveProperty('evidence')
    }
  })

  it('withholds shared evidence for a rule-1 EXPENSE allocation with an unclassified residual', () => {
    const result = classifyRows({
      rows: [row({ category: null, legacyLabel: 'Misc', evidence: evidenceInput() })],
      allocationsByLineId: new Map([['tx-1', [{ treatment: 'expense', amountCents: -6_000 }]]]),
    })
    // -6,000 EXPENSE portion plus -4,000 unallocated residual classified by rule 6 (UNCLASSIFIED).
    expect(result.bucketTotals.EXPENSE).toBe(-6_000)
    const expenseLines = result.lines.filter(l => l.bucket === 'EXPENSE')
    expect(expenseLines).toHaveLength(1)
    expect(expenseLines[0].evidence).toEqual(withheldLineEvidence())
    expect(result.lines[1]).not.toHaveProperty('evidence')
  })

  it('withholds parent fields and shared document links on a business/personal split (PRD scope check)', () => {
    const parentSplitCount = 2
    const result = classifyRows({
      rows: [
        row({
          transactionId: 'split-1', lineId: 'split-1:s-biz', splitId: 's-biz', amountCents: -7_000,
          description: '£100 mixed hardware and personal', evidence: evidenceInput({ parentSplitCount }),
        }),
        row({
          transactionId: 'split-1', lineId: 'split-1:s-per', splitId: 's-per', amountCents: -3_000,
          projectId: 'proj-personal', description: '£100 mixed hardware and personal', evidence: evidenceInput({ parentSplitCount }),
        }),
      ],
      ...normalizeProjectFields({ personalProjectIds: ['proj-personal'] }, 'legacy'),
    })
    expect(result.ties).toBe(true)
    expect(sumExpenses(result.lines)).toBe(-7_000)
    const expense = result.lines.find(l => l.bucket === 'EXPENSE')!
    expect(expense.amountCents).toBe(-7_000)
    expect(expense.evidence).toEqual(withheldLineEvidence())
    expect(expense.evidence).not.toHaveProperty('description', 'Hardware store')
    expect(result.lines.find(l => l.bucket === 'OWNER_DRAW')).not.toHaveProperty('evidence')
  })

  it('withholds when splits span two expense groups or input coverage misses a parent split', () => {
    const crossGroup = classifyRows({
      rows: [
        row({ transactionId: 't-a', lineId: 't-a:1', splitId: '1', amountCents: -6_000, evidence: evidenceInput({ parentSplitCount: 2 }) }),
        row({ transactionId: 't-a', lineId: 't-a:2', splitId: '2', amountCents: -4_000, category: OTHER_EXPENSE_CATEGORY, evidence: evidenceInput({ parentSplitCount: 2 }) }),
      ],
    })
    for (const line of crossGroup.lines) expect(line.evidence).toEqual(withheldLineEvidence())

    const missingSplitInput = classifyRows({
      rows: [row({ transactionId: 't-b', lineId: 't-b:1', splitId: '1', amountCents: -6_000, evidence: evidenceInput({ parentSplitCount: 3 }) })],
    })
    expect(missingSplitInput.lines[0].evidence).toEqual(withheldLineEvidence())
  })

  it('keeps full evidence when every split of the parent is EXPENSE in the same group', () => {
    const result = classifyRows({
      rows: [
        row({ transactionId: 't-full', lineId: 't-full:1', splitId: '1', amountCents: -6_000, evidence: evidenceInput({ parentSplitCount: 2 }) }),
        row({ transactionId: 't-full', lineId: 't-full:2', splitId: '2', amountCents: -4_000, evidence: evidenceInput({ parentSplitCount: 2 }) }),
      ],
    })
    expect(sumExpenses(result.lines)).toBe(-10_000)
    for (const line of result.lines) {
      expect(line.evidence?.partialScope).toBeUndefined()
      expect(line.evidence?.description).toBe('Hardware store')
      expect(line.evidence?.receiptIds).toEqual(['r-1', 'r-2'])
    }
    // Document index built by union counts two receipts once each, not once per split.
    const docIds = [...new Set(result.lines.flatMap(l => l.evidence?.receiptIds ?? []))]
    expect(docIds).toEqual(['r-1', 'r-2'])
  })

  it('withholds on legacy transaction-level allocations that ignore splits', () => {
    const result = classifyRows({
      rows: [row({
        transactionId: 't-legacy', lineId: 't-legacy', splitId: null, allocationIgnoresSplits: true,
        category: null, legacyLabel: 'Old', evidence: evidenceInput({ parentSplitCount: 2 }),
      })],
      allocationsByLineId: new Map([['t-legacy', [{ treatment: 'expense', amountCents: -10_000 }]]]),
    })
    expect(result.lines[0].bucket).toBe('EXPENSE')
    expect(result.lines[0].evidence).toEqual(withheldLineEvidence())
  })

  it('withholdOutOfScopeSplitEvidence narrows safely without mutating stored lines', () => {
    const base = classifyRows({
      rows: [
        row({ transactionId: 't-cat', lineId: 't-cat:1', splitId: '1', amountCents: -6_000, evidence: evidenceInput({ parentSplitCount: 2 }) }),
        row({ transactionId: 't-cat', lineId: 't-cat:2', splitId: '2', amountCents: -4_000, category: OTHER_EXPENSE_CATEGORY, evidence: evidenceInput({ parentSplitCount: 2 }) }),
      ],
    }).lines
    // Cross-group already withheld at build; use two splits same group, different categories.
    const sameGroup = classifyRows({
      rows: [
        row({ transactionId: 't-c', lineId: 't-c:1', splitId: '1', amountCents: -6_000, evidence: evidenceInput({ parentSplitCount: 2 }) }),
        row({
          transactionId: 't-c', lineId: 't-c:2', splitId: '2', amountCents: -4_000,
          category: { ...EXPENSE_CATEGORY, id: 'cat-repairs-2' }, evidence: evidenceInput({ parentSplitCount: 2 }),
        }),
      ],
    }).lines
    expect(sameGroup.every(l => l.evidence?.partialScope !== true)).toBe(true)

    const oneCategory = sameGroup.filter(l => l.categoryId === 'cat-repairs')
    const projected = withholdOutOfScopeSplitEvidence(sameGroup, oneCategory)
    expect(projected).toHaveLength(1)
    expect(projected[0].evidence).toEqual(withheldLineEvidence())
    // Original full-scope objects are untouched.
    expect(sameGroup[0].evidence?.partialScope).toBeUndefined()
    expect(sameGroup[0].evidence?.description).toBe('Hardware store')
    // Full selection keeps full evidence.
    expect(withholdOutOfScopeSplitEvidence(sameGroup, sameGroup)).toEqual(sameGroup)
    expect(base.every(l => l.evidence?.partialScope === true)).toBe(true)
  })

  it('leaves lines without evidence input untouched for old-snapshot/hash compatibility', () => {
    const legacy = classifyRows({ rows: [row()] })
    expect(legacy.lines[0]).not.toHaveProperty('evidence')
    expect(JSON.stringify(legacy.lines)).not.toContain('evidence')

    const previewInput: StatementsEngineInput = {
      scope: normalizeProjectFields({
        entityName: 'Synthetic LLC', basis: 'CASH', fiscalYear: 2026, asOfDate: '2026-02-28', currency: 'USD',
        accountIds: ['acc-1'], personalProjectIds: [], comparatives: [], includeDepreciation: false,
      }, 'legacy') as StatementsEngineInput['scope'],
      today: '2026-02-28', accounts: [{ id: 'acc-1', name: 'Checking', kind: 'CASH', currency: 'USD' }],
      groups: [], rows: [row()], balanceRows: [], anchors: [], debts: [], balanceItems: [], properties: [], leases: [],
    }
    const preview = buildStatementsPreview(previewInput)
    expect(preview.classified[0]).not.toHaveProperty('evidence')
    // Enriched evidence changes the canonical payload hash for NEW snapshots,
    // while identical inputs keep the hash deterministic.
    const enrichedPreview = buildStatementsPreview({
      ...previewInput,
      rows: [row({ evidence: evidenceInput() })],
    })
    expect(hashCanonical(preview)).toBe(hashCanonical(buildStatementsPreview(previewInput)))
    expect(hashCanonical(enrichedPreview)).not.toBe(hashCanonical(preview))
  })
})

// ── Loader boundary ownership checks (in-memory Prisma double) ────────────────

describe('H1 loadStatementInputs evidence ownership and scoping', () => {
  const day = (value: string) => new Date(`${value}T00:00:00Z`)
  const set = {
    id: 'set-1', entityName: 'Synthetic LLC', basis: 'CASH', fiscalYear: 2026,
    asOfDate: day('2026-02-28'), currency: 'USD',
    accountIds: ['acc-1'], personalProjectIds: [], comparatives: [], includeDepreciation: false, waivers: [],
  }

  function fakeDb(transactions: unknown[]) {
    const empty = vi.fn(async () => [])
    return {
      account: { findMany: vi.fn(async () => [{ id: 'acc-1', name: 'Checking', type: 'CHECKING', currency: 'USD' }]) },
      categoryGroup: { findMany: empty },
      category: { findMany: empty },
      accountBalanceAnchor: { findMany: empty },
      statementPeriod: { findMany: empty },
      debt: { findMany: empty },
      balanceItem: { findMany: empty },
      project: { findMany: vi.fn(async (args?: { where?: { accountingRole?: string } }) =>
        args?.where?.accountingRole === 'PERSONAL' ? [{ id: 'proj-personal' }] : []) },
      lease: { findMany: empty },
      securityDepositEvent: { findMany: empty },
      userPreference: { findUnique: vi.fn(async () => null) },
      transaction: { findMany: vi.fn(async () => transactions) },
      allocationSet: { findMany: empty },
      movementMatch: { findMany: empty },
    }
  }

  const categoryRef = (id: string, groupId: string, groupName: string, taxType: string, userId = 'owner') => ({
    id, name: id, groupId, statementRole: null, userId, group: { name: groupName, taxType },
  })

  it('passes only owned payee/receipt/bill/work-order refs and withholds on mixed-scope splits end-to-end', async () => {
    const txRows = [
      {
        id: 'tx-clean', accountId: 'acc-1', projectId: 'proj-biz', date: day('2026-02-05'), amount: '-45.00',
        description: 'Plumbing repair', category: null, categoryId: 'cat-rep', splitRevision: 0,
        categoryRef: categoryRef('cat-rep', 'g-rep', 'Repairs', 'expense'),
        account: { currency: 'USD' },
        payee: { id: 'p-owned', name: 'Joe Plumber', userId: 'owner' },
        receipts: [
          { id: 'r-b', userId: 'owner', projectId: null, project: null },
          { id: 'r-a', userId: 'owner', projectId: 'proj-biz', project: { userId: 'owner' } },
          // Adversarial fake double ignoring `where: { userId }` must still be filtered out.
          { id: 'r-foreign', userId: 'intruder', projectId: null, project: null },
          { id: 'r-foreign-proj', userId: 'owner', projectId: 'p-foreign', project: { userId: 'intruder' } },
        ],
        bill: {
          id: 'b-1', userId: 'owner', billNumber: 'B-100', projectId: 'proj-biz', project: { userId: 'owner' },
          workOrder: { id: 'wo-1', userId: 'owner', project: { userId: 'owner' } },
        },
        splits: [],
      },
      {
        id: 'tx-foreign-payee', accountId: 'acc-1', projectId: null, date: day('2026-02-06'), amount: '-12.00',
        description: 'Other repair', category: null, categoryId: 'cat-rep', splitRevision: 0,
        categoryRef: categoryRef('cat-rep', 'g-rep', 'Repairs', 'expense'),
        account: { currency: 'USD' },
        payee: { id: 'p-foreign', name: 'Other Tenant Vendor', userId: 'intruder' },
        receipts: [], bill: {
          id: 'b-foreign', userId: 'intruder', billNumber: 'X', projectId: null, project: null, workOrder: null,
        },
        splits: [],
      },
      {
        id: 'tx-split', accountId: 'acc-1', projectId: null, date: day('2026-02-07'), amount: '-100.00',
        description: 'Mixed £100 supply run', category: null, categoryId: null, splitRevision: 1,
        categoryRef: null, account: { currency: 'USD' },
        payee: { id: 'p-owned', name: 'Hardware Co', userId: 'owner' },
        receipts: [{ id: 'r-shared', userId: 'owner', projectId: null, project: null }],
        bill: null,
        splits: [
          {
            id: 'sp-biz', amount: '-70.00', categoryId: 'cat-rep', projectId: 'proj-biz', sortOrder: 0,
            category: categoryRef('cat-rep', 'g-rep', 'Repairs', 'expense'),
          },
          {
            id: 'sp-per', amount: '-30.00', categoryId: null, projectId: 'proj-personal', sortOrder: 1,
            category: null,
          },
        ],
      },
      {
        id: 'tx-foreign-wo', accountId: 'acc-1', projectId: null, date: day('2026-02-08'), amount: '-5.00',
        description: 'Owned bill, foreign work order', category: null, categoryId: 'cat-rep', splitRevision: 0,
        categoryRef: categoryRef('cat-rep', 'g-rep', 'Repairs', 'expense'), account: { currency: 'USD' },
        payee: null, receipts: [],
        bill: {
          id: 'b-owned', userId: 'owner', billNumber: 'B-9', projectId: null, project: null,
          workOrder: { id: 'wo-foreign', userId: 'intruder', projectId: null, project: null },
        },
        splits: [],
      },
    ]
    const loaded = await loadStatementInputs(fakeDb(txRows) as never, 'owner', set as never)
    const woRow = loaded.engine.rows.find(r => r.transactionId === 'tx-foreign-wo')!
    expect(woRow.evidence?.billId).toBe('b-owned')
    expect(woRow.evidence?.workOrderId).toBeNull()
    const clean = loaded.engine.rows.find(r => r.transactionId === 'tx-clean')!
    expect(clean.evidence).toEqual({
      payee: { id: 'p-owned', name: 'Joe Plumber' },
      receiptIds: ['r-a', 'r-b'],
      billId: 'b-1', billNumber: 'B-100', workOrderId: 'wo-1',
      parentSplitCount: 0,
    })
    const foreign = loaded.engine.rows.find(r => r.transactionId === 'tx-foreign-payee')!
    expect(foreign.evidence?.payee).toBeNull()
    expect(foreign.evidence?.billId).toBeNull()

    const preview = buildStatementsPreview(loaded.engine)
    const cleanLine = preview.classified.find(l => l.transactionId === 'tx-clean')!
    expect(cleanLine.evidence?.receiptIds).toEqual(['r-a', 'r-b'])
    const splitExp = preview.classified.find(l => l.transactionId === 'tx-split' && l.bucket === 'EXPENSE')!
    expect(splitExp.amountCents).toBe(-7_000)
    expect(splitExp.evidence).toEqual(withheldLineEvidence())
    expect(sumExpenses(preview.classified)).toBe(-4_500 - 1_200 - 500 - 7_000)
  })
})
