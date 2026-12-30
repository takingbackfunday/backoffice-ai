/**
 * Interim financial statements — shared domain primitives.
 *
 * Money in this module is always a signed **integer number of cents**
 * (`Cents`, re-exported from the tax-close core). The pure engine does no I/O
 * and no floating-point arithmetic; Prisma boundary conversion happens in
 * `load.ts`.
 *
 * Sign conventions that hold everywhere:
 *   - `Transaction.amount` is signed: money in is positive, money out is negative.
 *   - A credit-card account stores purchases negative and payments positive, so
 *     the signed account balance is negative when money is owed.
 *   - P&L lines keep the ledger sign: revenue is positive, expenses negative.
 *   - Bucket totals therefore sum to the gross signed ledger activity.
 */

import type { Cents } from '@/lib/tax-close/types'

export { assertCents, centsFromDecimal, centsToDisplay, centsToString, parseCents, sumCents } from '@/lib/tax-close/types'
export type { Cents } from '@/lib/tax-close/types'
export { TaxCloseError } from '@/lib/tax-close/types'

/** The five readiness steps shown in the rail (PRD §3). */
export const STATEMENT_STEPS = ['scope', 'books', 'classify', 'assets_debts', 'review'] as const
export type StatementStep = (typeof STATEMENT_STEPS)[number]

/** What a non-P&L category means on the balance sheet (schema enum mirror). */
export const STATEMENT_ROLES = [
  'TRANSFER',
  'CARD_PAYMENT',
  'OWNER_DRAW',
  'OWNER_CONTRIBUTION',
  'LOAN_PROCEEDS',
  'LOAN_PRINCIPAL',
  'DEPOSIT_HELD',
  'DEPOSIT_RETURNED',
  'CAPITAL_PURCHASE',
  'ASSET_SALE_PROCEEDS',
  'ESCROW',
] as const
export type StatementRole = (typeof STATEMENT_ROLES)[number]

/**
 * Exactly one bucket per cent of in-scope activity (SDD §3.2). Revenue and
 * expense buckets carry their category group; every other bucket is a
 * balance-sheet movement. `UNCLASSIFIED` is never folded into a P&L line.
 */
export const STATEMENT_BUCKETS = [
  'REVENUE',
  'EXPENSE',
  'TRANSFER',
  'CARD_PAYMENT',
  'OWNER_DRAW',
  'OWNER_CONTRIBUTION',
  'LOAN_PROCEEDS',
  'LOAN_PRINCIPAL',
  'DEPOSIT_HELD',
  'DEPOSIT_RETURNED',
  'CAPITAL_PURCHASE',
  'ASSET_SALE_PROCEEDS',
  'ESCROW',
  'UNCLASSIFIED',
] as const
export type StatementBucketId = (typeof STATEMENT_BUCKETS)[number]

/** Which precedence rule in SDD §3.2 placed a line. */
export type ClassifyRule = 1 | 2 | 3 | 4 | 5 | 6

export type StatementWarningCode =
  | 'STALE_AS_OF'
  | 'ANCHOR_FAR'
  | 'DEBT_BALANCE_FAR'
  | 'PERSONAL_PROJECT_PL'
  | 'INTEREST_AS_RENT'
  | 'PRINCIPAL_NOT_RECORDED'
  | 'DEPOSIT_MISMATCH'
  | 'CAPITAL_CANDIDATE'
  | 'OVERDRAFT'
  | 'MATCHED_MOVEMENT_ON_PL'
  | 'PARTIAL_MOVEMENT_REMAINDER'
  | 'CONFLICTING_MOVEMENT_ALLOCATION'
  | 'ALLOCATION_IGNORES_SPLITS'
  | 'ESCROW_NEGATIVE'
  | 'ESCROW_ANCHOR_MISMATCH'

export type StatementBlockerCode =
  | 'SCOPE_INCOMPLETE'
  | 'MULTI_CURRENCY'
  | 'COVERAGE_GAP'
  | 'ANCHOR_MISSING'
  | 'ANCHOR_CONFLICT'
  | 'ROLLFORWARD_BREAK'
  | 'UNCLASSIFIED'
  | 'TRANSFER_RESIDUAL'
  | 'FIXED_ASSET_MISSING'
  | 'DEBT_BALANCE_MISSING'
  | 'EQUITY_DIFFERENCE'

/** Balance-sheet class comes from `AccountType`: cards are liabilities. */
export type AccountKind = 'CASH' | 'CREDIT_CARD'

export type AccountInfo = {
  id: string
  name: string
  kind: AccountKind
  currency: string
}

export type CategoryGroupInfo = {
  id: string
  name: string
  sortOrder: number
  taxType: 'income' | 'expense' | 'non_deductible' | null
  scheduleRef: string | null
}

export type CategoryInfo = {
  id: string
  name: string
  groupId: string
  statementRole: StatementRole | null
}

/**
 * One in-scope ledger row, already resolved by the loader through
 * `resolveLedgerCategory()` so the classifier behaves identically to the
 * accountant export. `category` is the owned current category record when the
 * row has a stored, owned `categoryId`; `legacyLabel` is a free-text label
 * with no category record.
 */
export type StatementRowInput = {
  transactionId: string
  /** `transactionId`, or `${transactionId}:${splitId}` for a split line (SDD §3.9). */
  lineId?: string
  /** Set on split lines; null for the unsplit row itself. */
  splitId?: string | null
  accountId: string
  workspaceId: string | null
  /** UTC calendar day, `YYYY-MM-DD`. */
  date: string
  amountCents: Cents
  description: string
  category: {
    id: string
    name: string
    statementRole: StatementRole | null
    groupId: string
    groupName: string
    groupTaxType: 'income' | 'expense' | 'non_deductible' | null
  } | null
  legacyLabel: string | null
  /**
   * A valid legacy (transaction-level) allocation applies to a split row; it
   * still wins rule 1 but raises `ALLOCATION_IGNORES_SPLITS`.
   */
  allocationIgnoresSplits?: boolean
  /**
   * Optional owner-checked evidence from the loader (H1). Only used on
   * `EXPENSE` classified lines; absent on older snapshots and pure fixtures
   * that do not supply it.
   */
  evidence?: StatementRowEvidenceInput
}

/** Owned payee reference carried in H1 expense line evidence. */
export type EvidencePayee = { id: string; name: string }

/** Loader-supplied, owner-filtered evidence input for one ledger row (H1). */
export type StatementRowEvidenceInput = {
  payee?: EvidencePayee | null
  receiptIds?: string[]
  billId?: string | null
  billNumber?: string | null
  workOrderId?: string | null
  /** Number of splits on the parent bank entry (0 for an unsplit entry). */
  parentSplitCount?: number
}

/**
 * Optional evidence attached to forward cash-basis `EXPENSE` classified lines
 * (H1). Identifiers only — never file URLs, storage keys, notes or counts.
 * When `partialScope` is true, parent fields and shared document links are
 * withheld (null / empty) so an excluded split or partial drill-down view
 * cannot be inferred through them. Absent on pre-H1 snapshots.
 */
export type ClassifiedLineEvidence = {
  description: string | null
  payee: EvidencePayee | null
  receiptIds: string[]
  billId: string | null
  billNumber: string | null
  workOrderId: string | null
  partialScope?: boolean
}

/** Active tax-close allocation portion for a row (rule 1). */
export type AllocationPortionInput = {
  amountCents: Cents
  treatment: 'rent_income' | 'expense' | 'refundable_deposit' | 'excluded' | 'unresolved'
}

/**
 * One validated tax-close movement-match leg (rule 2), signed to this leg.
 * `matchedCents` is the portion of the row the counterpart leg covers
 * (`0 < |matchedCents| <= |row.amountCents|`, same sign as the row);
 * `remainderCents = row.amountCents - matchedCents` (0 when exact) stays
 * visible as UNCLASSIFIED instead of being folded into the movement bucket.
 */
export type MovementMatchInput = {
  matchId: string
  kind: 'TRANSFER' | 'CARD_SETTLEMENT'
  matchedCents: Cents
  remainderCents: Cents
}

export type ClassifiedLine = {
  transactionId: string
  /** Set on lines that came from a split row (SDD §3.9). */
  splitId?: string | null
  accountId: string
  workspaceId: string | null
  date: string
  amountCents: Cents
  bucket: StatementBucketId
  rule: ClassifyRule
  groupId: string | null
  groupName: string | null
  categoryId: string | null
  categoryName: string | null
  /** Set only for `UNCLASSIFIED` lines. */
  unclassifiedReason?: 'UNCLASSIFIED_ROLE' | 'UNCLASSIFIED'
  warnings: StatementWarningCode[]
  /** Forward-only optional H1 evidence; only populated on EXPENSE lines. */
  evidence?: ClassifiedLineEvidence
}

/** Activity rows for balance windows; a subset of the row shape above. */
export type ActivityRow = {
  transactionId: string
  accountId: string
  /** UTC calendar day, `YYYY-MM-DD`. */
  date: string
  amountCents: Cents
}

export type BalanceSource = 'STATEMENT' | 'ONLINE_BALANCE' | 'OWNER_DECLARED'

/** A dated balance: the account balance at the END of the calendar day. */
export type AccountAnchorInput = {
  id: string
  accountId: string
  date: string
  balanceCents: Cents
  source: BalanceSource
  evidence: string | null
  /** Present when the anchor was read through from a tax-close statement period. */
  periodStatus?: 'unverified' | 'reconciled' | 'owner_attested' | 'needs_review' | 'mismatched' | null
}

/**
 * Entered tax-close statement periods are read through as anchors with no
 * copying. A period counts as entered when it is not blank by the existing
 * `service.ts` predicate — see `isEnteredStatementPeriod`.
 */
export type StatementPeriodInput = {
  accountId: string
  /** `YYYY-MM`. */
  period: string
  openingBalanceCents: Cents
  closingBalanceCents: Cents
  status: 'unverified' | 'reconciled' | 'owner_attested' | 'needs_review' | 'mismatched'
  sourceEvidence: string | null
  statementActivityCents: Cents
  lineCount: number
}

export type DebtKind =
  | 'MORTGAGE'
  | 'HELOC'
  | 'TERM_LOAN'
  | 'LINE_OF_CREDIT'
  | 'VEHICLE'
  | 'EQUIPMENT'
  | 'OWNER_LOAN'
  | 'OTHER'

export type DebtStatus = 'CURRENT' | 'PAST_DUE' | 'PAID_OFF'

export type DebtBalanceInput = {
  id: string
  date: string
  /** Positive = owed. */
  balanceCents: Cents
  evidence: string | null
}

export type DebtInput = {
  id: string
  creditor: string
  kind: DebtKind
  workspaceId: string | null
  currency: string
  originalAmountCents: Cents | null
  originationDate: string | null
  interestRatePct: number | null
  monthlyPaymentCents: Cents | null
  maturityDate: string | null
  collateral: string | null
  status: DebtStatus
  toBeRefinanced: boolean
  balances: DebtBalanceInput[]
}

export type BalanceItemKind =
  | 'FIXED_ASSET_COST'
  | 'IMPROVEMENTS'
  | 'ACCUMULATED_DEPRECIATION'
  | 'OTHER_ASSET'
  | 'OTHER_LIABILITY'

/**
 * Point-in-time item, carried forward until superseded: the latest item with
 * `date <= t` wins. Property kinds are keyed per property; other assets and
 * liabilities are keyed per property + label.
 */
export type BalanceItemInput = {
  id: string
  workspaceId: string | null
  kind: BalanceItemKind
  label: string
  date: string
  amountCents: Cents
  evidence: string | null
}

export type DepreciationEntryInput = {
  id: string
  /** `YYYY-MM` */
  month: string
  /** Positive magnitude. */
  amountCents: Cents
  basis: string
}

/**
 * One fixed-asset register row (R2 single-source rule): for any workspace with
 * register assets, the legacy `FIXED_ASSET_COST` / `IMPROVEMENTS` /
 * `ACCUMULATED_DEPRECIATION` balance items are ignored and gross basis /
 * accumulated depreciation derive from these rows instead. `costBasisCents`
 * enters the balance sheet at `placedInServiceDate` and leaves at
 * `disposedDate`; accumulated depreciation at `t` is the prior carryover plus
 * posted entries whose month-end is `<= t`.
 */
export type FixedAssetInput = {
  id: string
  workspaceId: string | null
  name: string
  currency: string
  placedInServiceDate: string
  costBasisCents: Cents
  priorAccumulatedDepreciationCents: Cents
  priorAsOfDate: string | null
  disposedDate: string | null
  saleProceedsCents: Cents | null
  depreciationEntries: DepreciationEntryInput[]
}

/**
 * One PITI escrow reserve entry (R3): stored amounts are positive magnitudes
 * (ADJUSTMENT signed) and the sign derives from `kind` — see
 * `src/lib/debts/escrow.ts`, the single source for the sign rules.
 */
export type EscrowEntryInput = {
  id: string
  debtId: string
  workspaceId: string | null
  date: string
  kind: import('@/lib/debts/escrow').EscrowEntryKind
  /** Positive magnitude; signed for ADJUSTMENT. */
  amountCents: Cents
}

/** One servicer-stated escrow balance anchor (ES-R4); see `src/lib/debts/escrow.ts`. */
export type EscrowAnchorInput = import('@/lib/debts/escrow').EscrowBalanceAnchorInput

export type LeaseInput = {
  id: string
  workspaceId: string
  startDate: string
  endDate: string | null
  status: string
  securityDepositCents: Cents
}

export type PropertyInput = {
  workspaceId: string
  name: string
  purchasePriceCents: Cents | null
  purchaseDate: string | null
}

export type WaiverInput = {
  code: StatementBlockerCode
  subjectKey: string
  explanation: string
  byUserId: string
  at: string
}

export type ComparativeId = 'PRIOR_YTD' | 'PRIOR_FY'

export const COMPARATIVE_IDS: ComparativeId[] = ['PRIOR_YTD', 'PRIOR_FY']

/** The "Mortgage interest" / "Other interest" groups come from the seed names. */
export const INTEREST_GROUP_NAMES = ['mortgage interest', 'other interest'] as const

export function isInterestGroupName(name: string): boolean {
  const normalized = name.trim().toLowerCase()
  return INTEREST_GROUP_NAMES.some(candidate => candidate === normalized)
}

export type StatementScope = {
  entityName: string | null
  basis: string
  fiscalYear: number
  asOfDate: string
  /** Null until the loader resolves the single in-scope currency. */
  currency: string | null
  accountIds: string[]
  personalWorkspaceIds: string[]
  comparatives: ComparativeId[]
  includeDepreciation: boolean
}

/** Balance-side inputs for one point in time (the engine derives O from the fiscal year). */
export type BalanceContextInput = {
  scope: StatementScope
  /** `YYYY-MM-DD` for "today", used only for the stale-as-of badge. */
  today: string
  accounts: AccountInfo[]
  groups: CategoryGroupInfo[]
  /** In-scope rows over the current period and any comparative ranges. */
  rows: StatementRowInput[]
  /** Rows over the wider balance window `[min(anchorDate) + 1, max(anchorDate)]`. */
  balanceRows: ActivityRow[]
  anchors: AccountAnchorInput[]
  debts: DebtInput[]
  balanceItems: BalanceItemInput[]
  /** Fixed-asset register rows (R2); absent means legacy balance items only. */
  fixedAssets?: FixedAssetInput[]
  properties: PropertyInput[]
  leases: LeaseInput[]
  waivers: WaiverInput[]
}

export type BalanceProvenance = {
  anchorId: string | null
  anchorDate: string | null
  rowsRolled: number
  daysFromAnchor: number
  /** True when no anchor at all exists for the account. */
  noAnchor: boolean
}

export type BalanceAtResult = {
  accountId: string
  date: string
  balanceCents: Cents
  provenance: BalanceProvenance
}

export type AnchorConflict = {
  accountId: string
  date: string
  balancesCents: Cents[]
}

export type RollForwardCheck = {
  accountId: string
  from: string
  to: string
  openingCents: Cents
  activityCents: Cents
  expectedClosingCents: Cents
  actualClosingCents: Cents
  differenceCents: Cents
  ties: boolean
  /** True when the difference is close to twice the activity (sign hint). */
  signSuspicion: boolean
}

export type CoverageGap = {
  accountId: string
  subjectKey: string
  month: string | null
  kind: 'no_rows' | 'interior_month' | 'silent_tail'
  message: string
}

export type PnlCategoryLine = {
  categoryId: string | null
  categoryName: string | null
  amountCents: Cents
}

export type PnlGroupLine = {
  groupId: string
  groupName: string
  amountCents: Cents
  categories: PnlCategoryLine[]
}

export type IncomeStatement = {
  from: string
  to: string
  label: string
  revenue: PnlGroupLine[]
  operatingExpenses: PnlGroupLine[]
  netOperatingIncomeCents: Cents
  interest: PnlGroupLine[]
  /** Non-cash, and only when the owner opts in. Signed (negative). */
  depreciationCents: Cents
  /**
   * Non-cash disposal gain/loss on register assets disposed in the period
   * (gain positive), included in net income only with depreciation. Optional
   * because stored snapshots predating R2 have no such field (renders as 0).
   */
  disposalGainLossCents?: Cents
  /**
   * Non-cash servicer escrow disbursements in the period (signed, negative;
   * already inside `operatingExpenses` as the escrow group). Optional because
   * stored snapshots predating R3 have no such field (renders as absent).
   */
  escrowDisbursementsCents?: Cents
  netIncomeCents: Cents
  unclassified: { netCents: Cents; count: number }
  memo: {
    ebitdaCents: Cents
    annualDebtServiceCents: Cents | null
    /** Indicative; shown only when every active debt has a payment. */
    dscr: number | null
  }
  warnings: StatementWarningCode[]
}

export type BalanceSheetAccountRow = {
  accountId: string
  accountName: string
  kind: AccountKind
  balanceCents: Cents
  provenance: BalanceProvenance
}

export type FixedAssetRow = {
  workspaceId: string | null
  label: string
  costCents: Cents
  improvementsCents: Cents
  accumulatedDepreciationCents: Cents
  netCents: Cents
}

/** One debt's escrow reserve balance at a date (R3 balance-sheet asset). */
export type EscrowReserveRow = {
  debtId: string
  creditor: string
  workspaceId: string | null
  /** Signed reserve balance; negative only when entries over-disburse (warned). */
  balanceCents: Cents
}

/**
 * Latest servicer anchor for one debt whose ledger-at-anchor-date balance
 * disagrees with the stated balance (ES-R4). Optional on the sheet because
 * stored snapshots predating ES-R4 have no anchor comparison.
 */
export type EscrowAnchorMismatchRow = {
  debtId: string
  creditor: string
  anchorDate: string
  servicerBalanceCents: Cents
  computedBalanceCents: Cents
  /** `computed − servicer` at the anchor date. */
  mismatchCents: Cents
}

export type OtherItemRow = {
  label: string
  workspaceId: string | null
  amountCents: Cents
}

/** Prior year-end balances, line by line, for the balance-sheet comparative. */
export type OpeningBalanceSheet = {
  date: string
  accounts: { accountId: string; accountName: string; kind: AccountKind; balanceCents: Cents }[]
  cashCents: Cents
  cardLiabilitiesCents: Cents
  fixedAssets: FixedAssetRow[]
  fixedAssetsNetCents: Cents
  escrowReserves?: EscrowReserveRow[]
  escrowReservesCents?: Cents
  otherAssets: OtherItemRow[]
  otherAssetsCents: Cents
  debts: { debtId: string; creditor: string; isCard: boolean; balanceCents: Cents }[]
  debtTotalCents: Cents
  depositsHeldCents: Cents
  otherLiabilities: OtherItemRow[]
  otherLiabilitiesCents: Cents
  totalAssetsCents: Cents
  totalLiabilitiesCents: Cents
  netAssetsCents: Cents
}

export type DebtScheduleRow = {
  debtId: string
  creditor: string
  kind: DebtKind | 'CREDIT_CARD'
  collateral: string | null
  originalAmountCents: Cents | null
  originationDate: string | null
  interestRatePct: number | null
  monthlyPaymentCents: Cents | null
  maturityDate: string | null
  status: DebtStatus | 'CURRENT'
  balanceCents: Cents
  balanceDate: string | null
  daysFromAsOf: number | null
  isCard: boolean
  toBeRefinanced: boolean
}

export type DifferenceAttribution = {
  rollForwardCents: Cents
  transfersCents: Cents
  unclassifiedCents: Cents
  debtCents: Cents
  depositsCents: Cents
  fixedAssetsCents: Cents
  /**
   * R3 8th bucket: `ΔEscrow + Σ ESCROW + Σ disbursements`. Optional because
   * stored snapshots predating R3 have no such component (renders absent and
   * the stored total still ties without it).
   */
  escrowCents?: Cents
  otherItemsCents: Cents
  totalCents: Cents
  /** Accounts/debts/properties behind each non-zero component. */
  subjects: {
    accounts: string[]
    debts: string[]
    properties: string[]
    transactionIds: string[]
  }
}

export type BalanceSheet = {
  asOfDate: string
  openingDate: string
  /** Prior year-end lines for the comparative column (R8). */
  opening: OpeningBalanceSheet
  accounts: BalanceSheetAccountRow[]
  cashCents: Cents
  cardLiabilitiesCents: Cents
  fixedAssets: FixedAssetRow[]
  fixedAssetsNetCents: Cents
  escrowReserves?: EscrowReserveRow[]
  escrowReservesCents?: Cents
  /** ES-R4: debts whose latest servicer anchor disagrees with the ledger at that date. */
  escrowAnchorMismatches?: EscrowAnchorMismatchRow[]
  otherAssets: OtherItemRow[]
  otherAssetsCents: Cents
  debts: DebtScheduleRow[]
  debtTotalCents: Cents
  /** Debt schedule total including in-scope cards. */
  scheduleTotalCents: Cents
  depositsHeldCents: Cents
  otherLiabilities: OtherItemRow[]
  otherLiabilitiesCents: Cents
  totalAssetsCents: Cents
  totalLiabilitiesCents: Cents
  netAssetsCents: Cents
  openingEquityCents: Cents
  netIncomeCents: Cents
  contributionsCents: Cents
  drawsCents: Cents
  expectedEquityCents: Cents
  unreconciledDifferenceCents: Cents
  attribution: DifferenceAttribution
  warnings: StatementWarningCode[]
}

export type Blocker = {
  code: StatementBlockerCode
  step: StatementStep
  subjectKey: string
  message: string
  amountCents: Cents | null
  /** Whether a signed explanation may waive this blocker. */
  waivable: boolean
  /** Line count behind an aggregate blocker (e.g. UNCLASSIFIED); optional for stored payloads. */
  lineCount?: number
}

export type ReadinessWarning = {
  code: StatementWarningCode
  step: StatementStep
  subjectKey: string
  message: string
  amountCents: Cents | null
}

export type NextAction = {
  code: string
  step: StatementStep
  action: string
  reason: string
  evidence: string[]
  resolution: 'user_or_app' | 'mcp_review'
  amountCents: Cents | null
}

export type ReadinessStepState = {
  blockers: (Blocker & { waived: boolean; waiverExplanation: string | null })[]
  warnings: ReadinessWarning[]
}

export type Readiness = {
  ready: boolean
  steps: Record<StatementStep, ReadinessStepState>
  nextActions: NextAction[]
}

export type StatementsPreview = {
  scope: StatementScope
  scopeDisclosure: Readonly<{ accounts: string; deposits: string; otherItems: string }>
  incomeStatement: IncomeStatement
  balanceSheet: BalanceSheet
  readiness: Readiness
  /** Rows the preview classified, with buckets and rule numbers (XLSX detail). */
  classified: ClassifiedLine[]
  bucketTotals: Record<StatementBucketId, Cents>
  /** Current-period gross signed activity the buckets must sum to. */
  grossActivityCents: Cents
  /** Coverage gaps per account-month (books step + XLSX exceptions). */
  coverage: CoverageGap[]
  /** Anchor-pair roll-forward checks touching the close window. */
  rollForward: RollForwardCheck[]
  comparatives?: import('./comparative-pnl').ComparativePnl
}
