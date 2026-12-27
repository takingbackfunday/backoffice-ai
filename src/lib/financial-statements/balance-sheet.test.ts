import { describe, expect, it } from 'vitest'
import { buildStatementsPreview } from './preview'
import {
  AccountInfo, CategoryGroupInfo, DebtInput, StatementsPreview, StatementRowInput, WaiverInput,
} from './types'
import type { StatementsEngineInput } from './preview'

// ── Base fixture: a small, complete set of books ────────────────────────────
// checking + one card; rent, insurance, a card purchase + settlement, an owner
// draw, a duplex with cost basis and depreciation, and one active lease.

const groups: CategoryGroupInfo[] = [
  { id: 'g-rent', name: 'Rental income', sortOrder: 0, taxType: 'income', scheduleRef: 'E' },
  { id: 'g-ins', name: 'Insurance', sortOrder: 1, taxType: 'expense', scheduleRef: 'C,E' },
  { id: 'g-rep', name: 'Repairs', sortOrder: 2, taxType: 'expense', scheduleRef: 'C,E' },
  { id: 'g-mi', name: 'Mortgage interest', sortOrder: 10, taxType: 'expense', scheduleRef: 'E' },
  { id: 'g-nd', name: 'Transfers & non-deductible', sortOrder: 20, taxType: 'non_deductible', scheduleRef: 'none' },
]

const CAT = {
  rent: { id: 'c-rent', name: 'Rents received', statementRole: null, groupId: 'g-rent', groupName: 'Rental income', groupTaxType: 'income' as const },
  insurance: { id: 'c-ins', name: 'Property insurance', statementRole: null, groupId: 'g-ins', groupName: 'Insurance', groupTaxType: 'expense' as const },
  repairs: { id: 'c-rep', name: 'General repairs', statementRole: null, groupId: 'g-rep', groupName: 'Repairs', groupTaxType: 'expense' as const },
  mortgageInterest: { id: 'c-mi', name: 'Mortgage interest (rental property)', statementRole: null, groupId: 'g-mi', groupName: 'Mortgage interest', groupTaxType: 'expense' as const },
  transfer: { id: 'c-transfer', name: 'Account transfer', statementRole: 'TRANSFER' as const, groupId: 'g-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible' as const },
  cardPayment: { id: 'c-card', name: 'Credit card payment', statementRole: 'CARD_PAYMENT' as const, groupId: 'g-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible' as const },
  draw: { id: 'c-draw', name: "Owner's draw / distribution", statementRole: 'OWNER_DRAW' as const, groupId: 'g-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible' as const },
  deposit: { id: 'c-dep', name: 'Security deposit held', statementRole: 'DEPOSIT_HELD' as const, groupId: 'g-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible' as const },
  capital: { id: 'c-cap', name: 'Capital improvement / asset purchase', statementRole: 'CAPITAL_PURCHASE' as const, groupId: 'g-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible' as const },
  loanPrincipal: { id: 'c-lp', name: 'Loan principal repayment', statementRole: 'LOAN_PRINCIPAL' as const, groupId: 'g-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible' as const },
}

const accounts: AccountInfo[] = [
  { id: 'checking', name: 'Business Checking', kind: 'CASH', currency: 'USD' },
  { id: 'card', name: 'Business Card', kind: 'CREDIT_CARD', currency: 'USD' },
]

function row(transactionId: string, accountId: string, date: string, amountCents: number, category: StatementRowInput['category'], workspaceId: string | null = null): StatementRowInput {
  return { transactionId, accountId, date, amountCents, category, workspaceId, description: transactionId, legacyLabel: null }
}

const baseRows: StatementRowInput[] = [
  row('rent-01', 'checking', '2026-01-05', 300_000, CAT.rent, 'prop-a'),
  row('insurance', 'checking', '2026-02-10', -60_000, CAT.insurance, 'prop-a'),
  row('card-purchase', 'card', '2026-03-05', -25_000, CAT.repairs, 'prop-a'),
  row('card-pay-out', 'checking', '2026-03-20', -25_000, CAT.cardPayment),
  row('card-pay-in', 'card', '2026-03-20', 25_000, CAT.cardPayment),
  row('owner-draw', 'checking', '2026-04-15', -50_000, CAT.draw, 'personal'),
]

const baseAnchors = [
  { id: 'ck-o', accountId: 'checking', date: '2025-12-31', balanceCents: 1_000_000, source: 'STATEMENT' as const, evidence: 'Dec 2025 statement' },
  { id: 'ck-d', accountId: 'checking', date: '2026-06-30', balanceCents: 1_165_000, source: 'STATEMENT' as const, evidence: 'Jun 2026 statement' },
  { id: 'card-o', accountId: 'card', date: '2025-12-31', balanceCents: -200_000, source: 'STATEMENT' as const, evidence: 'Dec 2025 statement' },
  { id: 'card-18', accountId: 'card', date: '2026-03-18', balanceCents: -225_000, source: 'STATEMENT' as const, evidence: 'Card statement closing 2026-03-18' },
  { id: 'card-d', accountId: 'card', date: '2026-06-30', balanceCents: -200_000, source: 'STATEMENT' as const, evidence: 'Jun 2026 statement' },
]

const baseItems = [
  { id: 'cost-1', workspaceId: 'prop-a', kind: 'FIXED_ASSET_COST' as const, label: 'Purchase price', date: '2025-12-31', amountCents: 2_000_000, evidence: 'Closing statement' },
  { id: 'acc-o', workspaceId: 'prop-a', kind: 'ACCUMULATED_DEPRECIATION' as const, label: 'Accumulated depreciation', date: '2025-12-31', amountCents: 100_000, evidence: '2025 Form 4562' },
  { id: 'acc-d', workspaceId: 'prop-a', kind: 'ACCUMULATED_DEPRECIATION' as const, label: 'Accumulated depreciation', date: '2026-06-30', amountCents: 150_000, evidence: null },
]

const baseInput = (over: Partial<StatementsEngineInput> = {}): StatementsEngineInput => ({
  scope: {
    entityName: 'GMAS Properties', basis: 'CASH', fiscalYear: 2026, asOfDate: '2026-06-30', currency: 'USD',
    accountIds: ['checking', 'card'], personalWorkspaceIds: ['personal'], comparatives: [], includeDepreciation: true,
  },
  today: '2026-07-05',
  accounts, groups,
  rows: baseRows,
  balanceRows: baseRows,
  anchors: baseAnchors,
  movementMatchesByLineId: new Map([
    ['card-pay-out', { matchId: 'match-card', kind: 'CARD_SETTLEMENT' as const, matchedCents: -25_000, remainderCents: 0 }],
    ['card-pay-in', { matchId: 'match-card', kind: 'CARD_SETTLEMENT' as const, matchedCents: 25_000, remainderCents: 0 }],
  ]),
  debts: [],
  balanceItems: baseItems,
  properties: [{ workspaceId: 'prop-a', name: 'Duplex', purchasePriceCents: 2_000_000, purchaseDate: '2024-06-01' }],
  leases: [{ id: 'lease-1', workspaceId: 'prop-a', startDate: '2025-06-01', endDate: '2026-12-31', status: 'ACTIVE', securityDepositCents: 150_000 }],
  ...over,
})

const build = (over: Partial<StatementsEngineInput> = {}): StatementsPreview => buildStatementsPreview(baseInput(over))

// ── Equity tie on complete books ────────────────────────────────────────────

describe('buildBalanceSheet — the equity tie (SDD §6)', () => {
  it('balances by construction on a complete fixture: Δ = 0 and the tie holds', () => {
    const preview = build()
    const sheet = preview.balanceSheet
    expect(sheet.cashCents).toBe(1_165_000)
    expect(sheet.cardLiabilitiesCents).toBe(200_000)
    expect(sheet.fixedAssetsNetCents).toBe(1_850_000)
    expect(sheet.depositsHeldCents).toBe(150_000)
    expect(sheet.netAssetsCents).toBe(2_665_000)
    expect(sheet.openingEquityCents).toBe(2_550_000)
    expect(preview.incomeStatement.netIncomeCents).toBe(165_000)
    expect(sheet.drawsCents).toBe(50_000)
    expect(sheet.expectedEquityCents).toBe(2_665_000)
    expect(sheet.unreconciledDifferenceCents).toBe(0)
    expect(sheet.attribution.totalCents).toBe(0)
    // the balance sheet identity and the schedule → liability tie
    expect(sheet.totalAssetsCents - sheet.totalLiabilitiesCents).toBe(sheet.netAssetsCents)
    expect(sheet.scheduleTotalCents).toBe(sheet.debtTotalCents + sheet.cardLiabilitiesCents)
  })

  it('never uses equity as a plug: a broken tie shows the difference and attributes it', () => {
    // 100,000 leaves checking to an out-of-scope account, with no counterpart
    const transferRow = row('transfer-out', 'checking', '2026-05-01', -100_000, CAT.transfer)
    const preview = build({
      rows: [...baseRows, transferRow],
      balanceRows: [...baseRows, transferRow],
      anchors: baseAnchors.map(anchor => anchor.id === 'ck-d' ? { ...anchor, balanceCents: 1_065_000 } : anchor),
    })
    const sheet = preview.balanceSheet
    expect(sheet.unreconciledDifferenceCents).toBe(-100_000)
    expect(sheet.attribution.transfersCents).toBe(-100_000)
    expect(sheet.attribution.totalCents).toBe(sheet.unreconciledDifferenceCents)
    expect(preview.readiness.steps.classify.blockers.some(b => b.code === 'TRANSFER_RESIDUAL')).toBe(true)
  })

  it('keeps the signed attribution identity with opposite partial remainders and surfaces every leg', () => {
    const partialRows = [
      row('partial-out', 'checking', '2026-04-01', -11_000, CAT.transfer),
      row('partial-in', 'card', '2026-04-01', 10_000, CAT.transfer),
      row('partial-out-2', 'checking', '2026-05-01', -10_000, CAT.transfer),
      row('partial-in-2', 'card', '2026-05-01', 11_000, CAT.transfer),
    ]
    const preview = build({
      rows: [...baseRows, ...partialRows],
      balanceRows: [...baseRows, ...partialRows],
      anchors: baseAnchors.map(anchor => anchor.id === 'ck-d' ? { ...anchor, balanceCents: 1_144_000 }
        : anchor.id === 'card-d' ? { ...anchor, balanceCents: -179_000 } : anchor),
      movementMatchesByLineId: new Map([
        ...baseInput().movementMatchesByLineId!,
        ['partial-out', { matchId: 'match-p1', kind: 'TRANSFER' as const, matchedCents: -10_000, remainderCents: -1_000 }],
        ['partial-in', { matchId: 'match-p1', kind: 'TRANSFER' as const, matchedCents: 10_000, remainderCents: 0 }],
        ['partial-out-2', { matchId: 'match-p2', kind: 'TRANSFER' as const, matchedCents: -10_000, remainderCents: 0 }],
        ['partial-in-2', { matchId: 'match-p2', kind: 'TRANSFER' as const, matchedCents: 10_000, remainderCents: 1_000 }],
      ]),
    })
    const sheet = preview.balanceSheet
    // Signed buckets net to zero, so attribution stays signed and tied — the
    // remainders are visible as lines/blocker, never folded into the buckets.
    expect(preview.bucketTotals.UNCLASSIFIED).toBe(0)
    expect(preview.bucketTotals.TRANSFER).toBe(0)
    expect(sheet.attribution.transfersCents).toBe(0)
    expect(sheet.attribution.unclassifiedCents).toBe(0)
    expect(sheet.attribution.totalCents).toBe(sheet.unreconciledDifferenceCents)
    expect(sheet.unreconciledDifferenceCents).toBe(0)
    expect(sheet.attribution.subjects.transactionIds).toEqual(expect.arrayContaining([
      'partial-out', 'partial-in', 'partial-out-2', 'partial-in-2',
    ]))
    const remainders = preview.classified.filter(line => line.warnings.includes('PARTIAL_MOVEMENT_REMAINDER'))
    expect(remainders.map(line => line.amountCents)).toEqual([-1_000, 1_000])
    const blocker = preview.readiness.steps.classify.blockers.find(entry => entry.code === 'UNCLASSIFIED')
    expect(blocker).toMatchObject({ amountCents: 2_000, lineCount: 2, waivable: false })
  })

  it('keeps the identity when a card carries a credit (positive) balance', () => {
    // The card was overpaid: its signed balance is positive, so the card
    // liability is negative. Every equation still holds.
    const preview = build({
      anchors: baseAnchors.map(anchor => anchor.id === 'card-d' ? { ...anchor, balanceCents: 50_000 } : anchor),
    })
    const sheet = preview.balanceSheet
    expect(sheet.cardLiabilitiesCents).toBe(-50_000)
    expect(sheet.attribution.totalCents).toBe(sheet.unreconciledDifferenceCents)
    expect(sheet.totalAssetsCents - sheet.totalLiabilitiesCents).toBe(sheet.netAssetsCents)
    expect(sheet.scheduleTotalCents).toBe(sheet.debtTotalCents + sheet.cardLiabilitiesCents)
  })
})

// ── Gate 5: mortgage booked fully as interest ───────────────────────────────

describe('debt attribution (gate 5)', () => {
  const mortgage = (balanceAtEnd: number): DebtInput => ({
    id: 'debt-mortgage', creditor: 'Wells Fargo', kind: 'MORTGAGE', workspaceId: 'prop-a', currency: 'USD',
    originalAmountCents: 5_500_000, originationDate: '2024-05-01', interestRatePct: 6.5, monthlyPaymentCents: 120_000,
    maturityDate: '2054-05-01', collateral: 'Duplex', status: 'CURRENT', toBeRefinanced: false,
    balances: [
      { id: 'db-o', date: '2025-12-31', balanceCents: 5_000_000, evidence: 'Dec statement' },
      { id: 'db-d', date: '2026-06-30', balanceCents: balanceAtEnd, evidence: 'Jun statement' },
    ],
  })

  it('raises PRINCIPAL_NOT_RECORDED and equals the principal when the payment is all interest', () => {
    const payment = row('mtg-payment', 'checking', '2026-05-01', -120_000, CAT.mortgageInterest)
    const preview = build({
      rows: [...baseRows, payment],
      balanceRows: [...baseRows, payment],
      debts: [mortgage(4_980_000)],
    })
    const sheet = preview.balanceSheet
    expect(sheet.attribution.debtCents).toBe(20_000) // the principal that never reached LOAN_PRINCIPAL
    expect(sheet.warnings).toContain('PRINCIPAL_NOT_RECORDED')
    expect(preview.readiness.steps.assets_debts.warnings.some(w => w.code === 'PRINCIPAL_NOT_RECORDED')).toBe(true)
    expect(sheet.attribution.totalCents).toBe(sheet.unreconciledDifferenceCents)
  })

  it('the split clears the component and the warning', () => {
    const interest = row('mtg-interest', 'checking', '2026-05-01', -100_000, CAT.mortgageInterest)
    const principal = row('mtg-principal', 'checking', '2026-05-01', -20_000, CAT.loanPrincipal)
    const preview = build({
      rows: [...baseRows, interest, principal],
      balanceRows: [...baseRows, interest, principal],
      debts: [mortgage(4_980_000)],
    })
    const sheet = preview.balanceSheet
    expect(sheet.attribution.debtCents).toBe(0)
    expect(sheet.warnings).not.toContain('PRINCIPAL_NOT_RECORDED')
    expect(sheet.attribution.totalCents).toBe(sheet.unreconciledDifferenceCents)
  })
})

// ── Gate 6: security deposits ───────────────────────────────────────────────

describe('deposit attribution (gate 6)', () => {
  const leaseFromJanuary = [{ id: 'lease-1', workspaceId: 'prop-a', startDate: '2026-01-01', endDate: '2026-12-31', status: 'ACTIVE', securityDepositCents: 150_000 }]

  it('a deposit booked as DEPOSIT_HELD is a liability, not revenue, and it ties', () => {
    const deposit = row('deposit-in', 'checking', '2026-04-01', 150_000, CAT.deposit)
    const preview = build({
      rows: [...baseRows, deposit], balanceRows: [...baseRows, deposit], leases: leaseFromJanuary,
    })
    const sheet = preview.balanceSheet
    expect(preview.bucketTotals.DEPOSIT_HELD).toBe(150_000)
    expect(preview.incomeStatement.revenue.reduce((sum, group) => sum + group.amountCents, 0)).toBe(300_000)
    expect(sheet.attribution.depositsCents).toBe(0)
    expect(sheet.warnings).not.toContain('DEPOSIT_MISMATCH')
  })

  it('a deposit booked as rent leaves the deposits component standing', () => {
    const depositAsRent = row('deposit-in', 'checking', '2026-04-01', 150_000, CAT.rent)
    const preview = build({
      rows: [...baseRows, depositAsRent], balanceRows: [...baseRows, depositAsRent], leases: leaseFromJanuary,
    })
    const sheet = preview.balanceSheet
    expect(sheet.attribution.depositsCents).toBe(-150_000)
    expect(sheet.warnings).toContain('DEPOSIT_MISMATCH')
    expect(sheet.attribution.totalCents).toBe(sheet.unreconciledDifferenceCents)
  })
})

// ── Gate 8: capital purchases ───────────────────────────────────────────────

describe('fixed asset attribution (gate 8)', () => {
  const purchase = row('capital-buy', 'checking', '2026-04-10', -500_000, CAT.capital, 'prop-a')

  it('keeps a capital purchase out of the P&L and clears the component with an IMPROVEMENTS item', () => {
    const preview = build({
      rows: [...baseRows, purchase],
      balanceRows: [...baseRows, purchase],
      balanceItems: [...baseItems, { id: 'impr-1', workspaceId: 'prop-a', kind: 'IMPROVEMENTS', label: 'Roof replacement', date: '2026-04-30', amountCents: 500_000, evidence: 'Contractor invoice' }],
    })
    const sheet = preview.balanceSheet
    const expenseTotal = preview.incomeStatement.operatingExpenses.reduce((sum, group) => sum + group.amountCents, 0)
    expect(expenseTotal).toBe(-85_000) // unchanged by the purchase
    expect(sheet.attribution.fixedAssetsCents).toBe(0)
    expect(sheet.fixedAssetsNetCents).toBe(2_350_000)
    expect(sheet.attribution.totalCents).toBe(sheet.unreconciledDifferenceCents)
  })

  it('without the item the improvement is not on the balance sheet and the component stands', () => {
    const preview = build({
      rows: [...baseRows, purchase],
      balanceRows: [...baseRows, purchase],
    })
    const sheet = preview.balanceSheet
    expect(sheet.attribution.fixedAssetsCents).toBe(-500_000)
    expect(sheet.attribution.totalCents).toBe(sheet.unreconciledDifferenceCents)
  })
})

// ── Gate 2: the identity property test ──────────────────────────────────────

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

const randomCategories = [CAT.rent, CAT.insurance, CAT.repairs, CAT.transfer, CAT.cardPayment, CAT.draw, CAT.deposit, CAT.capital, CAT.loanPrincipal]

/** Completely random books — anchors, items, debts and audit rows need not agree. */
function randomInput(random: () => number): StatementsEngineInput {
  const includeDepreciation = random() < 0.5
  const extraRows: StatementRowInput[] = []
  const activityRowCount = Math.floor(random() * 10)
  for (let index = 0; index < activityRowCount; index += 1) {
    const magnitude = 1 + Math.floor(random() * 400_000)
    const date = `2026-${String(1 + Math.floor(random() * 6)).padStart(2, '0')}-${String(1 + Math.floor(random() * 28)).padStart(2, '0')}`
    extraRows.push(row(`rnd-${index}`, random() < 0.5 ? 'checking' : 'card', date, random() < 0.5 ? magnitude : -magnitude, randomCategories[Math.floor(random() * randomCategories.length)], random() < 0.3 ? 'prop-a' : null))
  }
  const balances: DebtInput['balances'] = []
  if (random() < 0.8) {
    balances.push({ id: 'db-o', date: '2025-12-31', balanceCents: random() < 0.5 ? 1_000_000 : 1_200_000, evidence: null })
    balances.push({ id: 'db-d', date: '2026-06-30', balanceCents: 1_000_000 + Math.floor(random() * 400_000), evidence: null })
  }
  const debts: DebtInput[] = random() < 0.6 ? [{
    id: 'debt-1', creditor: 'Bank', kind: 'TERM_LOAN', workspaceId: 'prop-a', currency: 'USD',
    originalAmountCents: 2_000_000, originationDate: '2024-01-01', interestRatePct: 5, monthlyPaymentCents: 40_000,
    maturityDate: '2028-01-01', collateral: null, status: 'CURRENT', toBeRefinanced: false, balances,
  }] : []

  return baseInput({
    scope: { ...baseInput().scope, includeDepreciation },
    rows: extraRows,
    balanceRows: extraRows,
    anchors: [
      { id: 'ck-o', accountId: 'checking', date: '2025-12-31', balanceCents: Math.floor(random() * 2_000_000), source: 'STATEMENT', evidence: null },
      { id: 'ck-d', accountId: 'checking', date: '2026-06-30', balanceCents: Math.floor(random() * 2_000_000), source: 'OWNER_DECLARED', evidence: null },
      { id: 'card-o', accountId: 'card', date: '2025-12-31', balanceCents: -Math.floor(random() * 500_000), source: 'STATEMENT', evidence: null },
      { id: 'card-d', accountId: 'card', date: '2026-06-28', balanceCents: -Math.floor(random() * 500_000), source: 'ONLINE_BALANCE', evidence: null },
    ],
    debts,
    balanceItems: [
      { id: 'cost', workspaceId: 'prop-a', kind: 'FIXED_ASSET_COST', label: 'Cost', date: '2025-12-31', amountCents: 2_000_000, evidence: null },
      { id: 'impr', workspaceId: 'prop-a', kind: 'IMPROVEMENTS', label: 'Improvements', date: '2026-05-01', amountCents: Math.floor(random() * 300_000), evidence: null },
      { id: 'acc-o', workspaceId: 'prop-a', kind: 'ACCUMULATED_DEPRECIATION', label: 'Accumulated', date: '2025-12-31', amountCents: 100_000, evidence: null },
      { id: 'acc-d', workspaceId: 'prop-a', kind: 'ACCUMULATED_DEPRECIATION', label: 'Accumulated', date: '2026-06-30', amountCents: 100_000 + Math.floor(random() * 200_000), evidence: null },
      { id: 'oa', workspaceId: null, kind: 'OTHER_ASSET', label: 'Prepaid insurance', date: '2026-01-01', amountCents: Math.floor(random() * 100_000), evidence: null },
      { id: 'ol', workspaceId: null, kind: 'OTHER_LIABILITY', label: 'Accrued fees', date: '2025-12-31', amountCents: Math.floor(random() * 100_000), evidence: null },
    ],
    leases: random() < 0.6
      ? [{ id: 'lease-1', workspaceId: 'prop-a', startDate: '2025-01-01', endDate: random() < 0.5 ? null : '2026-12-31', status: 'ACTIVE', securityDepositCents: Math.floor(random() * 300_000) }]
      : [],
  })
}

describe('difference attribution — identity property test (gate 2)', () => {
  it('components sum to Δ exactly across 400 random fixtures, for both depreciation settings', () => {
    const random = mulberry32(7)
    for (let fixture = 0; fixture < 400; fixture += 1) {
      const preview = buildStatementsPreview(randomInput(random))
      const sheet = preview.balanceSheet
      const { attribution } = sheet
      const components =
        attribution.rollForwardCents + attribution.transfersCents + attribution.unclassifiedCents +
        attribution.debtCents + attribution.depositsCents + attribution.fixedAssetsCents + attribution.otherItemsCents
      expect(components).toBe(attribution.totalCents)
      expect(attribution.totalCents).toBe(sheet.unreconciledDifferenceCents)
      expect(sheet.totalAssetsCents - sheet.totalLiabilitiesCents).toBe(sheet.netAssetsCents)
      expect(sheet.scheduleTotalCents).toBe(sheet.debtTotalCents + sheet.cardLiabilitiesCents)
      expect(Object.values(preview.bucketTotals).reduce((sum, value) => sum + value, 0)).toBe(preview.grossActivityCents)
    }
  })

  it('lands Δ = 0 when the books are complete by construction', () => {
    const random = mulberry32(11)
    for (let fixture = 0; fixture < 60; fixture += 1) {
      // Ledger-first books: anchors are derived from activity, the lease holds
      // exactly the deposits received, purchases have improvement items, and
      // debt movement is booked to LOAN_PROCEEDS / LOAN_PRINCIPAL.
      const rows: StatementRowInput[] = []
      let checking = 500_000
      let card = 0
      let depositIn = 0
      let debt = 2_000_000
      let improvements = 0
      const push = (transactionId: string, accountId: string, date: string, amountCents: number, category: StatementRowInput['category']) => {
        rows.push(row(transactionId, accountId, date, amountCents, category))
        if (accountId === 'checking') checking += amountCents
        else card += amountCents
      }
      push('rent', 'checking', '2026-02-01', 250_000 + Math.floor(random() * 50_000), CAT.rent)
      push('ins', 'checking', '2026-03-01', -(40_000 + Math.floor(random() * 20_000)), CAT.insurance)
      push('buy', 'card', '2026-03-10', -(10_000 + Math.floor(random() * 20_000)), CAT.repairs)
      push('pay-out', 'checking', '2026-03-20', -30_000, CAT.cardPayment)
      push('pay-in', 'card', '2026-03-20', 30_000, CAT.cardPayment)
      const deposit = 100_000 + Math.floor(random() * 100_000)
      depositIn += deposit
      push('deposit', 'checking', '2026-04-01', deposit, CAT.deposit)
      const draw = 20_000 + Math.floor(random() * 30_000)
      push('draw', 'checking', '2026-04-15', -draw, CAT.draw)
      const principal = 10_000 + Math.floor(random() * 20_000)
      push('principal', 'checking', '2026-05-01', -principal, CAT.loanPrincipal)
      debt -= principal
      const purchase = 50_000 + Math.floor(random() * 100_000)
      push('capital', 'checking', '2026-05-10', -purchase, CAT.capital)
      improvements += purchase

      const spring: StatementsEngineInput = {
        scope: { ...baseInput().scope, personalWorkspaceIds: [] },
        today: '2026-07-01',
        accounts, groups, rows, balanceRows: rows,
        anchors: [
          { id: 'ck-o', accountId: 'checking', date: '2025-12-31', balanceCents: 500_000, source: 'STATEMENT', evidence: null },
          { id: 'ck-d', accountId: 'checking', date: '2026-06-30', balanceCents: checking, source: 'STATEMENT', evidence: null },
          { id: 'card-o', accountId: 'card', date: '2025-12-31', balanceCents: 0, source: 'STATEMENT', evidence: null },
          { id: 'card-d', accountId: 'card', date: '2026-06-30', balanceCents: card, source: 'STATEMENT', evidence: null },
        ],
        movementMatchesByLineId: new Map([
          ['pay-out', { matchId: 'match-pay', kind: 'CARD_SETTLEMENT' as const, matchedCents: -30_000, remainderCents: 0 }],
          ['pay-in', { matchId: 'match-pay', kind: 'CARD_SETTLEMENT' as const, matchedCents: 30_000, remainderCents: 0 }],
        ]),
        debts: [{
          id: 'debt-1', creditor: 'Bank', kind: 'MORTGAGE', workspaceId: 'prop-a', currency: 'USD',
          originalAmountCents: 2_500_000, originationDate: '2023-01-01', interestRatePct: 6, monthlyPaymentCents: 30_000,
          maturityDate: '2050-01-01', collateral: null, status: 'CURRENT', toBeRefinanced: false,
          balances: [
            { id: 'db-o', date: '2025-12-31', balanceCents: 2_000_000, evidence: null },
            { id: 'db-d', date: '2026-06-30', balanceCents: debt, evidence: null },
          ],
        }],
        balanceItems: [
          { id: 'cost', workspaceId: 'prop-a', kind: 'FIXED_ASSET_COST', label: 'Cost', date: '2025-12-31', amountCents: 3_000_000, evidence: null },
          { id: 'impr', workspaceId: 'prop-a', kind: 'IMPROVEMENTS', label: 'Improvements', date: '2026-06-30', amountCents: improvements, evidence: null },
          { id: 'acc', workspaceId: 'prop-a', kind: 'ACCUMULATED_DEPRECIATION', label: 'Accumulated', date: '2025-12-31', amountCents: 200_000, evidence: null },
        ],
        properties: [{ workspaceId: 'prop-a', name: 'Duplex', purchasePriceCents: 3_000_000, purchaseDate: '2023-01-01' }],
        leases: [{ id: 'lease-1', workspaceId: 'prop-a', startDate: '2026-01-01', endDate: '2026-12-31', status: 'ACTIVE', securityDepositCents: depositIn }],
        waivers: [] as WaiverInput[],
      }
      const preview = buildStatementsPreview(spring)
      expect(preview.balanceSheet.unreconciledDifferenceCents).toBe(0)
      expect(preview.balanceSheet.attribution.totalCents).toBe(0)
      expect(preview.readiness.steps.review.blockers.filter(blocker => blocker.code === 'EQUITY_DIFFERENCE')).toEqual([])
    }
  })
})

// ── R2 single-source register ───────────────────────────────────────────────

describe('fixed-asset register — single-source rule', () => {
  const registerAsset = {
    id: 'fa-1', workspaceId: 'prop-a', name: 'Duplex building', currency: 'USD',
    placedInServiceDate: '2024-06-01', costBasisCents: 2_000_000,
    priorAccumulatedDepreciationCents: 100_000, priorAsOfDate: '2025-12-31',
    disposedDate: null, saleProceedsCents: null,
    depreciationEntries: [{ id: 'de-1', month: '2026-06', amountCents: 50_000, basis: 'RECOMMENDED' }],
  }

  it('register rows replace (never add to) the legacy balance items for the workspace', () => {
    const preview = build({ fixedAssets: [registerAsset] })
    expect(preview.balanceSheet.fixedAssets).toEqual([{
      workspaceId: 'prop-a', label: 'Duplex', costCents: 2_000_000, improvementsCents: 0,
      accumulatedDepreciationCents: 150_000, netCents: 1_850_000,
    }])
    expect(preview.incomeStatement.depreciationCents).toBe(-50_000)
    expect(preview.balanceSheet.unreconciledDifferenceCents).toBe(0)

    // Wildly different legacy items change nothing once the register exists.
    const junked = build({
      fixedAssets: [registerAsset],
      balanceItems: [
        { id: 'junk-cost', workspaceId: 'prop-a', kind: 'FIXED_ASSET_COST', label: 'Cost', date: '2025-12-31', amountCents: 9_999_999, evidence: null },
        { id: 'junk-acc', workspaceId: 'prop-a', kind: 'ACCUMULATED_DEPRECIATION', label: 'Accumulated', date: '2026-06-30', amountCents: 9_999_999, evidence: null },
      ],
    })
    expect(junked.balanceSheet.fixedAssetsNetCents).toBe(1_850_000)
    expect(junked.incomeStatement.depreciationCents).toBe(-50_000)
    expect(junked.balanceSheet.unreconciledDifferenceCents).toBe(0)
    // The register also satisfies the readiness cost-basis requirement.
    expect(preview.readiness.steps.assets_debts.blockers.filter(b => b.code === 'FIXED_ASSET_MISSING')).toEqual([])
  })

  it('a disposal with recorded proceeds ties cleanly when depreciation is included', () => {
    const assetSale = { id: 'c-sale', name: 'Asset sale proceeds', statementRole: 'ASSET_SALE_PROCEEDS' as const, groupId: 'g-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible' as const }
    const proceedsRow = row('sale-1', 'checking', '2026-03-31', 100_000, assetSale, 'prop-a')
    const disposed = {
      id: 'fa-old', workspaceId: 'prop-a', name: 'Old boiler', currency: 'USD',
      placedInServiceDate: '2025-01-01', costBasisCents: 120_000,
      priorAccumulatedDepreciationCents: 0, priorAsOfDate: null,
      disposedDate: '2026-03-31', saleProceedsCents: 100_000,
      depreciationEntries: [
        { id: 'de-jan', month: '2026-01', amountCents: 3_000, basis: 'RECOMMENDED' },
        { id: 'de-feb', month: '2026-02', amountCents: 3_000, basis: 'RECOMMENDED' },
        { id: 'de-mar', month: '2026-03', amountCents: 3_000, basis: 'RECOMMENDED' },
      ],
    }
    const anchors = [
      { id: 'ck-o', accountId: 'checking', date: '2025-12-31', balanceCents: 500_000, source: 'STATEMENT' as const, evidence: null },
      { id: 'ck-d', accountId: 'checking', date: '2026-06-30', balanceCents: 600_000, source: 'STATEMENT' as const, evidence: null },
      { id: 'card-o', accountId: 'card', date: '2025-12-31', balanceCents: 0, source: 'STATEMENT' as const, evidence: null },
      { id: 'card-d', accountId: 'card', date: '2026-06-30', balanceCents: 0, source: 'STATEMENT' as const, evidence: null },
    ]
    const preview = build({
      rows: [proceedsRow], balanceRows: [proceedsRow], anchors,
      balanceItems: [{ id: 'junk', workspaceId: 'prop-a', kind: 'FIXED_ASSET_COST', label: 'Old basis', date: '2025-12-31', amountCents: 999_999, evidence: null }],
      fixedAssets: [disposed], leases: [],
    })
    expect(preview.bucketTotals.ASSET_SALE_PROCEEDS).toBe(100_000)
    expect(preview.incomeStatement.depreciationCents).toBe(-9_000)
    expect(preview.incomeStatement.disposalGainLossCents).toBe(-11_000)
    expect(preview.incomeStatement.netIncomeCents).toBe(-20_000)
    expect(preview.balanceSheet.fixedAssetsNetCents).toBe(0)
    expect(preview.balanceSheet.unreconciledDifferenceCents).toBe(0)
    expect(preview.balanceSheet.attribution.totalCents).toBe(0)
    expect(preview.balanceSheet.attribution.fixedAssetsCents).toBe(0)

    // With depreciation excluded the gain/loss leaves net income and the
    // difference surfaces in attribution instead of hiding (Δ = −20,000).
    const gated = build({
      scope: { ...baseInput().scope, includeDepreciation: false },
      rows: [proceedsRow], balanceRows: [proceedsRow], anchors,
      balanceItems: [], fixedAssets: [disposed], leases: [],
    })
    expect(gated.incomeStatement.depreciationCents).toBe(0)
    expect(gated.incomeStatement.disposalGainLossCents).toBe(0)
    expect(gated.balanceSheet.unreconciledDifferenceCents).toBe(-20_000)
    expect(gated.balanceSheet.attribution.totalCents).toBe(-20_000)
  })
})

// ── PITI escrow reserves + 8th attribution bucket (R3, SDD §4.4) ───────────

describe('escrow reserves — contribution / disbursement / refund algebra', () => {
  const escrowCat = { id: 'c-esc', name: 'Mortgage escrow deposit', statementRole: 'ESCROW' as const, groupId: 'g-nd', groupName: 'Transfers & non-deductible', groupTaxType: 'non_deductible' as const }
  const mortgage: DebtInput = {
    id: 'debt-1', creditor: 'Big Bank', kind: 'MORTGAGE', workspaceId: 'prop-a', currency: 'USD',
    originalAmountCents: null, originationDate: null, interestRatePct: null, monthlyPaymentCents: null,
    maturityDate: null, collateral: null, status: 'CURRENT', toBeRefinanced: false, balances: [],
  }
  const withClose = (rows: StatementRowInput[], closeCents: number) => ({
    rows,
    balanceRows: rows.map(r => ({ transactionId: r.transactionId, accountId: r.accountId, date: r.date, amountCents: r.amountCents })),
    anchors: baseAnchors.map(a => a.id === 'ck-d' ? { ...a, balanceCents: closeCents } : a),
    debts: [mortgage],
  })
  const escrowEntry = (over: Partial<import('./types').EscrowEntryInput> & Pick<import('./types').EscrowEntryInput, 'id' | 'date' | 'kind' | 'amountCents'>) => ({
    debtId: 'debt-1', workspaceId: 'prop-a', ...over,
  })

  it('recorded contribution: reserve builds, Δ stays 0, escrow bucket nets to zero', () => {
    const rows = [...baseRows, row('escrow-out', 'checking', '2026-02-01', -20_000, escrowCat, 'prop-a')]
    const preview = build({
      ...withClose(rows, 1_145_000),
      escrowEntries: [escrowEntry({ id: 'e1', date: '2026-02-01', kind: 'CONTRIBUTION', amountCents: 20_000 })],
    })
    expect(preview.bucketTotals.ESCROW).toBe(-20_000)
    expect(preview.balanceSheet.escrowReservesCents).toBe(20_000)
    expect(preview.balanceSheet.escrowReserves).toEqual([
      { debtId: 'debt-1', creditor: 'Big Bank', workspaceId: 'prop-a', balanceCents: 20_000 },
    ])
    expect(preview.balanceSheet.opening.escrowReservesCents).toBe(0)
    expect(preview.incomeStatement.escrowDisbursementsCents).toBe(0)
    expect(preview.balanceSheet.attribution.escrowCents).toBe(0)
    expect(preview.balanceSheet.unreconciledDifferenceCents).toBe(0)
    expect(preview.balanceSheet.attribution.totalCents).toBe(0)
  })

  it('servicer disbursement: non-cash expense in NI, reserve falls, bucket nets to zero', () => {
    const preview = build({
      ...withClose(baseRows, 1_165_000),
      escrowEntries: [escrowEntry({ id: 'e1', date: '2026-05-01', kind: 'TAX_DISBURSEMENT', amountCents: 15_000 })],
    })
    expect(preview.incomeStatement.escrowDisbursementsCents).toBe(-15_000)
    const group = preview.incomeStatement.operatingExpenses.find(g => g.groupId === 'non-cash:escrow-disbursements')
    expect(group?.amountCents).toBe(-15_000)
    expect(group?.categories).toEqual([
      { categoryId: null, categoryName: 'Property taxes paid from escrow (non-cash)', amountCents: -15_000 },
    ])
    // Base NI 165,000 less the 15,000 disbursement.
    expect(preview.incomeStatement.netIncomeCents).toBe(150_000)
    expect(preview.balanceSheet.escrowReservesCents).toBe(-15_000)
    expect(preview.balanceSheet.warnings).toContain('ESCROW_NEGATIVE')
    expect(preview.readiness.steps.assets_debts.warnings.map(w => w.code)).toContain('ESCROW_NEGATIVE')
    expect(preview.balanceSheet.attribution.escrowCents).toBe(0)
    expect(preview.balanceSheet.unreconciledDifferenceCents).toBe(0)
  })

  it('servicer anchor ties at its date: no ES-R4 warning; a mismatch warns with the signed difference', () => {
    const rows = [...baseRows, row('escrow-out', 'checking', '2026-02-01', -20_000, escrowCat, 'prop-a')]
    const entries = [escrowEntry({ id: 'e1', date: '2026-02-01', kind: 'CONTRIBUTION', amountCents: 20_000 })]
    const tied = build({
      ...withClose(rows, 1_145_000),
      escrowEntries: entries,
      escrowAnchors: [{ id: 'a1', debtId: 'debt-1', date: '2026-02-01', balanceCents: 20_000 }],
    })
    expect(tied.balanceSheet.warnings).not.toContain('ESCROW_ANCHOR_MISMATCH')
    expect(tied.balanceSheet.escrowAnchorMismatches).toBeUndefined()

    const drifted = build({
      ...withClose(rows, 1_145_000),
      escrowEntries: entries,
      escrowAnchors: [{ id: 'a1', debtId: 'debt-1', date: '2026-02-01', balanceCents: 19_000 }],
    })
    expect(drifted.balanceSheet.warnings).toContain('ESCROW_ANCHOR_MISMATCH')
    expect(drifted.balanceSheet.escrowAnchorMismatches).toEqual([
      {
        debtId: 'debt-1', creditor: 'Big Bank', anchorDate: '2026-02-01',
        servicerBalanceCents: 19_000, computedBalanceCents: 20_000, mismatchCents: 1_000,
      },
    ])
    const warning = drifted.readiness.steps.assets_debts.warnings.find(w => w.code === 'ESCROW_ANCHOR_MISMATCH')
    expect(warning).toMatchObject({ subjectKey: 'debt-1', amountCents: 1_000 })
    expect(warning?.message).toContain('2026-02-01')
    // An anchor disagreement surfaces as a warning; it never moves the equity tie.
    expect(drifted.balanceSheet.unreconciledDifferenceCents).toBe(0)
    expect(drifted.balanceSheet.attribution.totalCents).toBe(0)
  })

  it('recorded refund: cash inflow mirrors the reserve decrease', () => {
    const rows = [...baseRows, row('escrow-refund', 'checking', '2026-05-01', 5_000, escrowCat, 'prop-a')]
    const preview = build({
      ...withClose(rows, 1_170_000),
      escrowEntries: [
        escrowEntry({ id: 'e0', date: '2025-06-01', kind: 'OPENING_BALANCE', amountCents: 30_000 }),
        escrowEntry({ id: 'e1', date: '2026-05-01', kind: 'REFUND', amountCents: 5_000 }),
      ],
    })
    expect(preview.bucketTotals.ESCROW).toBe(5_000)
    expect(preview.balanceSheet.opening.escrowReservesCents).toBe(30_000)
    expect(preview.balanceSheet.escrowReservesCents).toBe(25_000)
    expect(preview.balanceSheet.attribution.escrowCents).toBe(0)
    expect(preview.balanceSheet.unreconciledDifferenceCents).toBe(0)
  })

  it('unrecorded cash escrow outflow surfaces in the bucket instead of hiding', () => {
    const rows = [...baseRows, row('escrow-out', 'checking', '2026-02-01', -20_000, escrowCat, 'prop-a')]
    const preview = build({ ...withClose(rows, 1_145_000), escrowEntries: [] })
    expect(preview.balanceSheet.escrowReservesCents).toBe(0)
    expect(preview.balanceSheet.attribution.escrowCents).toBe(-20_000)
    expect(preview.balanceSheet.unreconciledDifferenceCents).toBe(-20_000)
    expect(preview.balanceSheet.attribution.totalCents).toBe(-20_000)
  })
})
