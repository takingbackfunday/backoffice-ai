import { describe, expect, it } from 'vitest'
import { classifyRows } from './classify'
import { AllocationPortionInput, ClassifiedLine, MovementMatchInput, StatementRowInput } from './types'

// ── Fixtures ────────────────────────────────────────────────────────────────

type CategoryOverrides = NonNullable<StatementRowInput['category']>

function category(over: Partial<CategoryOverrides> = {}): CategoryOverrides {
  return {
    id: 'cat-rent', name: 'Rents received', statementRole: null,
    groupId: 'group-rental-income', groupName: 'Rental income', groupTaxType: 'income',
    ...over,
  }
}

function row(over: Partial<StatementRowInput> = {}): StatementRowInput {
  return {
    transactionId: 'tx-1',
    accountId: 'checking',
    workspaceId: null,
    date: '2026-02-01',
    amountCents: 300_000,
    description: 'Monthly rent',
    category: category(),
    legacyLabel: null,
    ...over,
  }
}

const sumByBucket = (lines: ClassifiedLine[], bucket: ClassifiedLine['bucket']) =>
  lines.filter(line => line.bucket === bucket).reduce((total, line) => total + line.amountCents, 0)

function movement(kind: MovementMatchInput['kind'], matchedCents: number, remainderCents: number, matchId = 'match-1'): MovementMatchInput {
  return { matchId, kind, matchedCents, remainderCents }
}

// ── Rule 1: tax-close allocations (gate 10) ─────────────────────────────────

describe('classifyRows — rule 1 allocations (gate 10)', () => {
  it('a rent/deposit split overrides the category and unresolved portions fall through', () => {
    const rentRow = row({ transactionId: 'split-1', amountCents: 100_000 })
    const result = classifyRows({
      rows: [rentRow],
      allocationsByLineId: new Map<string, AllocationPortionInput[]>([[
        'split-1',
        [
          { amountCents: 60_000, treatment: 'rent_income' },
          { amountCents: 40_000, treatment: 'refundable_deposit' },
        ],
      ]]),
    })
    expect(result.ties).toBe(true)
    expect(sumByBucket(result.lines, 'REVENUE')).toBe(60_000)
    expect(sumByBucket(result.lines, 'DEPOSIT_HELD')).toBe(40_000)
    expect(result.lines.every(line => line.rule === 1)).toBe(true)
  })

  it('excluded and unresolved portions fall through for their amount', () => {
    const transferRow = row({
      transactionId: 'split-2', amountCents: -100_000,
      description: 'Move to savings',
      category: category({ id: 'cat-transfer', name: 'Account transfer', statementRole: 'TRANSFER', groupTaxType: 'non_deductible' }),
    })
    const result = classifyRows({
      rows: [transferRow],
      allocationsByLineId: new Map<string, AllocationPortionInput[]>([[
        'split-2',
        [
          { amountCents: -60_000, treatment: 'expense' },
          { amountCents: -40_000, treatment: 'unresolved' },
        ],
      ]]),
    })
    expect(result.ties).toBe(true)
    expect(sumByBucket(result.lines, 'EXPENSE')).toBe(-60_000)
    // the unresolved 40,000 falls through to the statementRole (TRANSFER)
    expect(sumByBucket(result.lines, 'TRANSFER')).toBe(-40_000)
    const fallthrough = result.lines.find(line => line.amountCents === -40_000)
    expect(fallthrough?.rule).toBe(4)
  })

  it('a refundable deposit is a liability inflow, not revenue', () => {
    const result = classifyRows({
      rows: [row({ transactionId: 'dep-1', amountCents: 150_000, description: 'Security deposit' })],
      allocationsByLineId: new Map([['dep-1', [{ amountCents: 150_000, treatment: 'refundable_deposit' }]]]),
    })
    expect(sumByBucket(result.lines, 'DEPOSIT_HELD')).toBe(150_000)
    expect(sumByBucket(result.lines, 'REVENUE')).toBe(0)
  })
})

// ── Rule 2: movement matches (gates 3, 4) ───────────────────────────────────

describe('classifyRows — movement matches (gates 3 and 4)', () => {
  it('counts the card purchase once as expense and nets the payment legs to zero', () => {
    const purchase = row({
      transactionId: 'card-buy', accountId: 'card', date: '2026-03-05', amountCents: -25_000,
      description: 'Hardware store',
      category: category({ id: 'cat-repairs', name: 'General repairs', groupId: 'group-repairs', groupName: 'Repairs', groupTaxType: 'expense' }),
    })
    const checkingLeg = row({ transactionId: 'pay-checking', accountId: 'checking', date: '2026-03-20', amountCents: -25_000, description: 'Card payment' })
    const cardLeg = row({ transactionId: 'pay-card', accountId: 'card', date: '2026-03-20', amountCents: 25_000, description: 'Payment received' })
    const result = classifyRows({
      rows: [purchase, checkingLeg, cardLeg],
      movementMatchesByLineId: new Map([
        ['pay-checking', movement('CARD_SETTLEMENT', -25_000, 0, 'match-card')],
        ['pay-card', movement('CARD_SETTLEMENT', 25_000, 0, 'match-card')],
      ]),
    })
    expect(result.ties).toBe(true)
    expect(sumByBucket(result.lines, 'EXPENSE')).toBe(-25_000) // counted exactly once
    expect(sumByBucket(result.lines, 'CARD_PAYMENT')).toBe(0) // legs net to zero
  })

  it('a transfer to an out-of-scope account leaves a nonzero transfer bucket', () => {
    const result = classifyRows({
      rows: [row({
        transactionId: 'transfer-out', amountCents: -100_000, description: 'Transfer to savings',
        category: category({ id: 'cat-transfer', name: 'Account transfer', statementRole: 'TRANSFER', groupTaxType: 'non_deductible' }),
      })],
    })
    expect(sumByBucket(result.lines, 'TRANSFER')).toBe(-100_000)
    expect(result.ties).toBe(true)
  })

  it('warns when a P&L-typed row is claimed by a movement match', () => {
    const result = classifyRows({
      rows: [row({ transactionId: 'm1', amountCents: -10_000 })],
      movementMatchesByLineId: new Map([['m1', movement('TRANSFER', -10_000, 0)]]),
    })
    expect(result.lines[0].warnings).toContain('MATCHED_MOVEMENT_ON_PL')
    expect(result.warnings.some(warning => warning.code === 'MATCHED_MOVEMENT_ON_PL')).toBe(true)
  })
})

// ── Partial movement remainders (slice C / C3) ──────────────────────────────

describe('classifyRows — partial movement remainders', () => {
  const expenseCategory = category({ id: 'cat-repairs', name: 'General repairs', groupId: 'group-repairs', groupName: 'Repairs', groupTaxType: 'expense' })
  const transferCategory = category({ id: 'cat-transfer', name: 'Account transfer', statementRole: 'TRANSFER', groupTaxType: 'non_deductible' })

  it('excludes only the matched €100 of a −€110 leg and leaves the −€10 remainder unclassified', () => {
    const purchase = row({
      transactionId: 'purchase', accountId: 'card', date: '2026-03-05', amountCents: -10_000,
      description: 'Hardware store', category: expenseCategory,
    })
    const out = row({
      transactionId: 'pay-out', accountId: 'checking', date: '2026-03-20', amountCents: -11_000,
      description: 'Card payment', category: transferCategory,
    })
    const inLeg = row({
      transactionId: 'pay-in', accountId: 'card', date: '2026-03-20', amountCents: 10_000,
      description: 'Payment received', category: transferCategory,
    })
    const result = classifyRows({
      rows: [purchase, out, inLeg],
      movementMatchesByLineId: new Map([
        ['pay-out', movement('CARD_SETTLEMENT', -10_000, -1_000, 'match-pay')],
        ['pay-in', movement('CARD_SETTLEMENT', 10_000, 0, 'match-pay')],
      ]),
    })
    expect(result.ties).toBe(true)
    expect(sumByBucket(result.lines, 'EXPENSE')).toBe(-10_000) // purchase counted once
    expect(sumByBucket(result.lines, 'CARD_PAYMENT')).toBe(0) // €100 excluded each side
    expect(sumByBucket(result.lines, 'UNCLASSIFIED')).toBe(-1_000)
    const outLines = result.lines.filter(line => line.transactionId === 'pay-out')
    expect(outLines).toHaveLength(2)
    expect(outLines[0]).toMatchObject({ bucket: 'CARD_PAYMENT', rule: 2, amountCents: -10_000, warnings: [] })
    expect(outLines[1]).toMatchObject({
      bucket: 'UNCLASSIFIED', rule: 2, amountCents: -1_000, unclassifiedReason: 'UNCLASSIFIED',
      groupId: null, categoryId: null, categoryName: null, warnings: ['PARTIAL_MOVEMENT_REMAINDER'],
    })
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: 'PARTIAL_MOVEMENT_REMAINDER', transactionId: 'pay-out', subjectKey: 'pay-out', amountCents: -1_000,
    }))
  })

  it('keeps opposite-signed remainders on separate lines instead of netting them away', () => {
    const out = row({
      transactionId: 'rem-out', accountId: 'checking', amountCents: -11_000,
      description: 'Transfer out', category: transferCategory,
    })
    const inLeg = row({
      transactionId: 'rem-in', accountId: 'savings', amountCents: 11_000,
      description: 'Transfer in', category: transferCategory,
    })
    const result = classifyRows({
      rows: [out, inLeg],
      movementMatchesByLineId: new Map([
        ['rem-out', movement('TRANSFER', -10_000, -1_000)],
        ['rem-in', movement('TRANSFER', 10_000, 1_000)],
      ]),
    })
    expect(result.ties).toBe(true)
    expect(sumByBucket(result.lines, 'UNCLASSIFIED')).toBe(0) // signed net hides both; lines do not
    expect(sumByBucket(result.lines, 'TRANSFER')).toBe(0)
    const remainders = result.lines.filter(line => line.warnings.includes('PARTIAL_MOVEMENT_REMAINDER'))
    expect(remainders.map(line => line.amountCents)).toEqual([-1_000, 1_000])
    expect(remainders.every(line => line.bucket === 'UNCLASSIFIED' && line.rule === 2)).toBe(true)
    expect(result.warnings.filter(warning => warning.code === 'PARTIAL_MOVEMENT_REMAINDER')).toHaveLength(2)
  })

  it('preserves the expense portion when the excluded portion covers the matched cents', () => {
    const result = classifyRows({
      rows: [row({
        transactionId: 'alloc-partial', amountCents: -11_000, description: 'Card payment',
        category: expenseCategory,
      })],
      allocationsByLineId: new Map<string, AllocationPortionInput[]>([['alloc-partial', [
        { amountCents: -1_000, treatment: 'expense' },
        { amountCents: -10_000, treatment: 'excluded' },
      ]]]),
      movementMatchesByLineId: new Map([['alloc-partial', movement('CARD_SETTLEMENT', -10_000, -1_000)]]),
    })
    expect(result.ties).toBe(true)
    expect(sumByBucket(result.lines, 'EXPENSE')).toBe(-1_000)
    expect(sumByBucket(result.lines, 'CARD_PAYMENT')).toBe(-10_000)
    expect(sumByBucket(result.lines, 'UNCLASSIFIED')).toBe(0)
    expect(result.lines.some(line => line.warnings.includes('PARTIAL_MOVEMENT_REMAINDER'))).toBe(false)
    expect(result.lines.find(line => line.bucket === 'EXPENSE')).toMatchObject({ rule: 1, amountCents: -1_000 })
  })

  it('consumes the matched budget across fallthrough portions and emits only the leftover', () => {
    const result = classifyRows({
      rows: [row({
        transactionId: 'alloc-leftover', amountCents: -11_000, description: 'Transfer out',
        category: transferCategory,
      })],
      allocationsByLineId: new Map<string, AllocationPortionInput[]>([['alloc-leftover', [
        { amountCents: -6_000, treatment: 'excluded' },
        { amountCents: -5_000, treatment: 'unresolved' },
      ]]]),
      movementMatchesByLineId: new Map([['alloc-leftover', movement('TRANSFER', -10_000, -1_000)]]),
    })
    expect(result.ties).toBe(true)
    expect(result.lines.map(line => [line.amountCents, line.bucket])).toEqual([
      [-6_000, 'TRANSFER'], [-4_000, 'TRANSFER'], [-1_000, 'UNCLASSIFIED'],
    ])
    expect(result.lines[2].warnings).toContain('PARTIAL_MOVEMENT_REMAINDER')
  })

  it('emits an uncovered row residual as a partial remainder after the allocated fallthrough', () => {
    const result = classifyRows({
      rows: [row({
        transactionId: 'alloc-residual', amountCents: -11_000, description: 'Transfer out',
        category: transferCategory,
      })],
      allocationsByLineId: new Map<string, AllocationPortionInput[]>([['alloc-residual', [
        { amountCents: -10_000, treatment: 'excluded' },
      ]]]),
      movementMatchesByLineId: new Map([['alloc-residual', movement('TRANSFER', -10_000, -1_000)]]),
    })
    expect(result.ties).toBe(true)
    expect(result.lines.map(line => [line.amountCents, line.bucket])).toEqual([
      [-10_000, 'TRANSFER'], [-1_000, 'UNCLASSIFIED'],
    ])
    expect(result.lines[1]).toMatchObject({ rule: 2, warnings: ['PARTIAL_MOVEMENT_REMAINDER'] })
  })

  it('fails closed when rule-1 portions claim cents already claimed by the match', () => {
    const result = classifyRows({
      rows: [row({
        transactionId: 'alloc-conflict', amountCents: -11_000, description: 'Card payment',
        category: expenseCategory,
      })],
      allocationsByLineId: new Map<string, AllocationPortionInput[]>([['alloc-conflict', [
        { amountCents: -10_000, treatment: 'expense' },
        { amountCents: -1_000, treatment: 'excluded' },
      ]]]),
      movementMatchesByLineId: new Map([['alloc-conflict', movement('CARD_SETTLEMENT', -10_000, -1_000)]]),
    })
    expect(result.ties).toBe(true)
    expect(result.lines).toHaveLength(1)
    expect(result.lines[0]).toMatchObject({
      bucket: 'UNCLASSIFIED', rule: 2, amountCents: -11_000, unclassifiedReason: 'UNCLASSIFIED',
      groupId: null, categoryId: null, warnings: ['CONFLICTING_MOVEMENT_ALLOCATION'],
    })
    expect(sumByBucket(result.lines, 'EXPENSE')).toBe(0)
    expect(sumByBucket(result.lines, 'CARD_PAYMENT')).toBe(0)
    expect(result.warnings).toContainEqual(expect.objectContaining({
      code: 'CONFLICTING_MOVEMENT_ALLOCATION', transactionId: 'alloc-conflict', amountCents: -11_000,
    }))
  })

  it('pins the one-leg-in-scope asymmetry: with no movement entry the leg classifies on its own', () => {
    // The loader emits a movement entry only when BOTH legs are in txById; a
    // counterpart outside the set's accounts drops the match entirely, so the
    // in-scope leg falls through to its category instead of rule 2.
    const leg = row({
      transactionId: 'one-leg', accountId: 'checking', amountCents: -11_000,
      description: 'Hardware store', category: expenseCategory,
    })
    const noEntry = classifyRows({ rows: [leg] })
    expect(noEntry.lines).toHaveLength(1)
    expect(noEntry.lines[0]).toMatchObject({ bucket: 'EXPENSE', rule: 5, amountCents: -11_000 })
    expect(noEntry.lines[0].warnings).not.toContain('PARTIAL_MOVEMENT_REMAINDER')
    // An entry keyed to the absent counterpart likewise never creates a line.
    const absentKey = classifyRows({
      rows: [leg],
      movementMatchesByLineId: new Map([['out-of-scope-leg', movement('CARD_SETTLEMENT', 10_000, 0)]]),
    })
    expect(absentKey.lines).toHaveLength(1)
    expect(absentKey.lines[0].bucket).toBe('EXPENSE')
    expect(absentKey.ties).toBe(true)
  })
})

// ── Rule 3: personal projects (gate 7) ──────────────────────────────────────

describe('classifyRows — personal projects (gate 7)', () => {
  it('sends an owner draw on a personal project to equity, never to an expense', () => {
    const draw = row({
      transactionId: 'draw-1', workspaceId: 'personal', amountCents: -50_000,
      description: 'Transfer to personal checking',
      category: category({ id: 'cat-draw', name: "Owner's draw / distribution", statementRole: 'OWNER_DRAW', groupId: 'group-transfers', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible' }),
    })
    const incomeOnPersonal = row({
      transactionId: 'income-personal', workspaceId: 'personal', amountCents: 20_000, description: 'Refund',
    })
    const result = classifyRows({
      rows: [draw, incomeOnPersonal],
      personalWorkspaceIds: ['personal'],
    })
    expect(sumByBucket(result.lines, 'OWNER_DRAW')).toBe(-50_000)
    expect(sumByBucket(result.lines, 'OWNER_CONTRIBUTION')).toBe(20_000)
    expect(sumByBucket(result.lines, 'EXPENSE')).toBe(0)
    expect(sumByBucket(result.lines, 'REVENUE')).toBe(0)
    expect(result.warnings.some(warning => warning.code === 'PERSONAL_PROJECT_PL')).toBe(true)
  })

  it('keeps transfers on a personal project in the transfer bucket', () => {
    const transfer = row({
      transactionId: 'personal-transfer', workspaceId: 'personal', amountCents: -30_000,
      category: category({ id: 'cat-transfer', name: 'Account transfer', statementRole: 'TRANSFER', groupTaxType: 'non_deductible' }),
    })
    const result = classifyRows({ rows: [transfer], personalWorkspaceIds: ['personal'] })
    expect(result.lines[0].bucket).toBe('TRANSFER')
    expect(result.lines[0].rule).toBe(4)
  })
})

// ── Rules 4–6 ───────────────────────────────────────────────────────────────

describe('classifyRows — rules 4 to 6', () => {
  it('maps every statement role to its bucket', () => {
    const roles = [
      ['TRANSFER', 'TRANSFER'], ['CARD_PAYMENT', 'CARD_PAYMENT'], ['OWNER_DRAW', 'OWNER_DRAW'],
      ['OWNER_CONTRIBUTION', 'OWNER_CONTRIBUTION'], ['LOAN_PROCEEDS', 'LOAN_PROCEEDS'],
      ['LOAN_PRINCIPAL', 'LOAN_PRINCIPAL'], ['DEPOSIT_HELD', 'DEPOSIT_HELD'],
      ['DEPOSIT_RETURNED', 'DEPOSIT_RETURNED'], ['CAPITAL_PURCHASE', 'CAPITAL_PURCHASE'],
      ['ASSET_SALE_PROCEEDS', 'ASSET_SALE_PROCEEDS'],
    ] as const
    for (const [role, bucket] of roles) {
      const result = classifyRows({
        rows: [row({
          transactionId: `role-${role}`,
          category: category({ id: `cat-${role}`, name: role, statementRole: role, groupTaxType: 'non_deductible' }),
        })],
      })
      expect(result.lines[0].bucket).toBe(bucket)
      expect(result.lines[0].rule).toBe(4)
    }
  })

  it('group taxType drives the P&L bucket and line, and creates the synthetic groups', () => {
    const income = classifyRows({ rows: [row({ transactionId: 'i' })] })
    expect(income.lines[0]).toMatchObject({ bucket: 'REVENUE', rule: 5, groupId: 'group-rental-income', groupName: 'Rental income' })
    const expense = classifyRows({
      rows: [row({
        transactionId: 'e', amountCents: -12_000,
        category: category({ id: 'cat-ins', name: 'Property insurance', groupId: 'group-insurance', groupName: 'Insurance', groupTaxType: 'expense' }),
      })],
    })
    expect(expense.lines[0]).toMatchObject({ bucket: 'EXPENSE', groupId: 'group-insurance' })
  })

  it('non_deductible without a role and uncategorized rows are unclassified', () => {
    const noRole = classifyRows({
      rows: [row({
        transactionId: 'nr', category: category({ id: 'cat-nr', name: 'Personal expenses', groupTaxType: 'non_deductible', statementRole: null }),
      })],
    })
    expect(noRole.lines[0]).toMatchObject({ bucket: 'UNCLASSIFIED', rule: 5, unclassifiedReason: 'UNCLASSIFIED_ROLE' })
    const uncategorized = classifyRows({ rows: [row({ transactionId: 'uc', category: null, legacyLabel: null })] })
    expect(uncategorized.lines[0]).toMatchObject({ bucket: 'UNCLASSIFIED', rule: 6, unclassifiedReason: 'UNCLASSIFIED' })
    const legacy = classifyRows({ rows: [row({ transactionId: 'lg', category: null, legacyLabel: 'Rents received' })] })
    expect(legacy.lines[0]).toMatchObject({ bucket: 'UNCLASSIFIED', rule: 6, categoryName: 'Rents received' })
  })

  it('raises INTEREST_AS_RENT for an interest description in a rent category', () => {
    const result = classifyRows({
      rows: [row({ transactionId: 'interest', amountCents: 1_130, description: 'Interest Earned' })],
    })
    expect(result.lines[0].warnings).toContain('INTEREST_AS_RENT')
  })

  it('raises CAPITAL_CANDIDATE for repairs at or above the threshold only', () => {
    const repairs = (amountCents: number) => row({
      transactionId: `repair-${amountCents}`, amountCents,
      category: category({ id: 'cat-repairs', name: 'General repairs', groupId: 'group-repairs', groupName: 'Repairs', groupTaxType: 'expense' }),
    })
    const big = classifyRows({ rows: [repairs(-250_000)] })
    expect(big.lines[0].warnings).toContain('CAPITAL_CANDIDATE')
    const small = classifyRows({ rows: [repairs(-249_999)] })
    expect(small.lines[0].warnings).not.toContain('CAPITAL_CANDIDATE')
  })
})

// ── Gate 1 property test: the disjoint bridge ───────────────────────────────

function mulberry32(seed: number) {
  let state = seed
  return () => {
    state |= 0
    state = (state + 0x6D2B79F5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }
}

const randomCategoryPool: CategoryOverrides[] = [
  category(),
  category({ id: 'cat-ins', name: 'Property insurance', groupId: 'group-insurance', groupName: 'Insurance', groupTaxType: 'expense' }),
  category({ id: 'cat-interest', name: 'Mortgage interest (rental property)', groupId: 'group-mortgage-interest', groupName: 'Mortgage interest', groupTaxType: 'expense' }),
  category({ id: 'cat-nd', name: 'Personal expenses', groupId: 'group-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible', statementRole: null }),
  category({ id: 'cat-transfer', name: 'Account transfer', groupId: 'group-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible', statementRole: 'TRANSFER' }),
  category({ id: 'cat-card', name: 'Credit card payment', groupId: 'group-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible', statementRole: 'CARD_PAYMENT' }),
  category({ id: 'cat-draw', name: "Owner's draw / distribution", groupId: 'group-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible', statementRole: 'OWNER_DRAW' }),
  category({ id: 'cat-contrib', name: 'Owner contribution', groupId: 'group-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible', statementRole: 'OWNER_CONTRIBUTION' }),
  category({ id: 'cat-deposit', name: 'Security deposit held', groupId: 'group-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible', statementRole: 'DEPOSIT_HELD' }),
  category({ id: 'cat-capital', name: 'Capital improvement / asset purchase', groupId: 'group-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible', statementRole: 'CAPITAL_PURCHASE' }),
]

describe('classifyRows — disjoint bridge property test (gate 1)', () => {
  it('keeps every cent in exactly one bucket across 300 random fixtures', () => {
    const random = mulberry32(42)
    for (let fixture = 0; fixture < 300; fixture += 1) {
      const rows: StatementRowInput[] = []
      const allocations = new Map<string, AllocationPortionInput[]>()
      const movements = new Map<string, MovementMatchInput>()
      const rowCount = 1 + Math.floor(random() * 12)
      for (let index = 0; index < rowCount; index += 1) {
        const magnitude = 1 + Math.floor(random() * 900_000)
        const amountCents = random() < 0.5 ? magnitude : -magnitude
        const useCategory = random() < 0.85
        const statementRow: StatementRowInput = {
          transactionId: `fx${fixture}-tx${index}`,
          accountId: random() < 0.6 ? 'checking' : 'card',
          workspaceId: random() < 0.2 ? 'personal' : random() < 0.5 ? 'prop-a' : null,
          date: `2026-0${1 + Math.floor(random() * 6)}-1${Math.floor(random() * 9)}`,
          amountCents,
          description: random() < 0.3 ? 'Interest Earned' : 'Fixture row',
          category: useCategory ? randomCategoryPool[Math.floor(random() * randomCategoryPool.length)] : null,
          legacyLabel: !useCategory && random() < 0.5 ? 'Old label' : null,
        }
        rows.push(statementRow)
        const roll = random()
        if (roll < 0.15) {
          // exact allocation split
          const portionCount = 1 + Math.floor(random() * 3)
          const portions: AllocationPortionInput[] = []
          const treatments = ['rent_income', 'expense', 'refundable_deposit', 'excluded', 'unresolved'] as const
          let remaining = Math.abs(amountCents)
          for (let part = 0; part < portionCount - 1 && remaining > 1; part += 1) {
            const cut = 1 + Math.floor(random() * (remaining - 1))
            portions.push({ amountCents: Math.sign(amountCents) * cut, treatment: treatments[Math.floor(random() * treatments.length)] })
            remaining -= cut
          }
          portions.push({ amountCents: Math.sign(amountCents) * remaining, treatment: treatments[Math.floor(random() * treatments.length)] })
          allocations.set(statementRow.transactionId, portions)
        } else if (roll < 0.25) {
          // Signed partial-or-exact match: matched cents keep the row's sign.
          const matchedAbs = 1 + Math.floor(random() * Math.abs(amountCents))
          const matchedCents = Math.sign(amountCents) * matchedAbs
          movements.set(statementRow.transactionId, {
            matchId: `fx-match-${fixture}-${index}`,
            kind: random() < 0.5 ? 'TRANSFER' : 'CARD_SETTLEMENT',
            matchedCents,
            remainderCents: amountCents - matchedCents,
          })
        }
      }
      const result = classifyRows({
        rows, allocationsByLineId: allocations, movementMatchesByLineId: movements,
        personalWorkspaceIds: ['personal'],
      })
      // buckets sum to the gross signed activity
      const accounted = Object.values(result.bucketTotals).reduce((total, value) => total + value, 0)
      expect(accounted).toBe(result.grossActivityCents)
      expect(result.ties).toBe(true)
      expect(result.violations).toEqual([])
      // every row's amount is fully covered by its lines
      for (const statementRow of rows) {
        const covered = result.lines
          .filter(line => line.transactionId === statementRow.transactionId)
          .reduce((total, line) => total + line.amountCents, 0)
        expect(covered).toBe(statementRow.amountCents)
      }
    }
  })
})
