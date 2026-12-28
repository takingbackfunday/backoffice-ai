import { z } from 'zod/v4'
import { coverageEvidenceFields } from './coverage-evidence'
import { attributionPreviewOutput } from '@/lib/attribution/contracts'
import { groupedScopedTaxWarningsOutput, groupedTaxWarningsOutput, scopedTaxWarningsOutput, taxWarningsOutput } from '@/lib/tax-warnings/contracts'
import { bulkAllocationPreviewOutput } from '@/lib/tax-close/bulk-allocation-preview'
import { allocationBatchReceipt } from '@/lib/tax-close/allocation-batches'
import { roleBatchPreviewOutput } from '@/lib/financial-statements/role-batch'
import { depositRollforwardOutput } from '@/lib/deposits/service'
import { periodLockStatusOutput } from '@/lib/period-locks/status'
import { getTaxIntakeOutput, saveTaxIntakeOutput } from './tax-intake-policy'
import { TAX_CLASSIFICATION_VALUES } from '@/lib/tax-1099/compute'

// Monthly Review prepare output (M3): the Review family is descriptor-owned,
// so the schema is wired here for contract consumers without a legacy map entry.
export { previewReviewDecisionOutputSchema } from './review-prepare-schemas'

// Monthly Review act outputs (M4): descriptor-owned like the rest of the
// Review family — re-exported here for contract consumers, never added to
// the legacy `toolTitles`/`toolOutputs` maps.
export {
  applyReviewDecisionOutputSchema, requestReviewConfirmationOutputSchema,
} from './review-apply-schemas'

const text = z.string()
const money = z.string()
const day = z.string()
const timestamp = z.string()
const page = <T extends z.ZodType>(item: T) => z.object({
  items: z.array(item),
  nextPage: z.number().int().nullable(),
})
const warnings = { warnings: z.array(z.string()) }
const linkedId = z.object({
  state: z.enum(['none', 'owned', 'unavailable']),
  id: z.string().nullable(),
})

// Step A (SDD Task 4.1): additive canonical project keys alongside the legacy
// `workspace*` output keys. Canonical fields are optional so payloads that
// have not passed through `withProjectOutput` still validate; once enriched,
// both keys are retained (including through strict objects, whose nested
// shapes are extended here to match). No MCP output schema currently declares
// `derivedWorkspaceId`, so no `derivedProjectId` field is declared yet.
const attributionPreviewOutputWithProject = attributionPreviewOutput.extend({
  suggestions: z.array(z.object({
    ...attributionPreviewOutput.shape.suggestions.element.shape,
    targetProjectId: z.string().optional(),
  })),
})
const bulkAllocationPreviewOutputWithProject = bulkAllocationPreviewOutput.extend({
  candidates: z.array(z.strictObject({
    ...bulkAllocationPreviewOutput.shape.candidates.element.shape,
    projectId: z.string().nullable().optional(),
  })),
  groups: z.array(z.strictObject({
    ...bulkAllocationPreviewOutput.shape.groups.element.shape,
    projectId: z.string().nullable().optional(),
  })),
})
const allocationBatchReceiptWithProject = allocationBatchReceipt.extend({
  groups: z.array(z.strictObject({
    ...allocationBatchReceipt.shape.groups.element.shape,
    projectId: z.string().nullable().optional(),
  })),
})
const depositRollforwardOutputWithProject = depositRollforwardOutput.extend({
  projectId: depositRollforwardOutput.shape.workspaceId.optional(),
})

const institution = z.object({ id: text, name: text, country: text, isGlobal: z.boolean() })
const account = z.object({
  id: text, name: text,
  type: z.enum(['CREDIT_CARD', 'DEBIT_CARD', 'CHECKING', 'SAVINGS', 'BUSINESS_CHECKING', 'TRUST_ACCOUNT']),
  currency: text, institutionSchemaId: text, lastImportAt: timestamp.nullable(), isActive: z.boolean(),
})
const importBatch = z.object({
  id: text, accountId: text, createdAt: timestamp, rowCount: z.number().int(), skippedCount: z.number().int(),
})
const project = z.object({
  id: text, name: text, slug: text, type: z.enum(['CLIENT', 'PROPERTY', 'OTHER']), isActive: z.boolean(),
  accountingRole: z.enum(['STANDARD', 'SHARED_OVERHEAD', 'PERSONAL', 'UNATTRIBUTED']),
})
const categoryGroup = z.object({
  id: text, name: text, sortOrder: z.number().int(), scheduleRef: text.nullable(), taxType: text.nullable(),
})
const category = z.object({ id: text, name: text, groupId: text, sortOrder: z.number().int(), statementRole: text.nullable(), is1099Trackable: z.boolean() })
const payee = z.object({
  id: text, name: text, defaultCategoryId: text.nullable(), vendorId: text.nullable(),
  networkDisposition: z.enum(['REPORTABLE', 'NETWORK']).nullable(),
})
const splitLine = z.object({
  id: text, lineId: text, amount: money, categoryId: text.nullable(),
  projectId: text.nullable(), projectName: text.nullable(), debtId: text.nullable(),
  sortOrder: z.number().int(), notes: text.nullable(),
})
// The split-state read/write tools round-trip raw references (workspaceId),
// while list rows resolve project names; keep the two schemas distinct.
const splitStateLine = z.object({
  id: text, lineId: text, amount: money, categoryId: text.nullable(),
  workspaceId: text.nullable(), projectId: text.nullable().optional(), debtId: text.nullable(),
  sortOrder: z.number().int(), notes: text.nullable(),
})
const transaction = z.object({
  id: text, date: day, amount: money, description: text,
  categoryId: text.nullable(), category: text.nullable(), accountId: text, payeeId: text.nullable(),
  notes: text.nullable(), tags: z.array(text), currency: text,
  projectId: text.nullable(), projectName: text.nullable(),
  splits: z.array(splitLine),
  linkage: z.object({
    invoicePayment: z.boolean(), pendingInvoicePaymentSuggestion: z.boolean(), bill: z.boolean(),
  }),
})
const transactionSplitsState = z.object({
  transactionId: text, splitRevision: z.number().int(), currency: text, amount: money, splits: z.array(splitStateLine),
})
// 1099 preview: totals + statuses + tinStatus only — no digits/addresses/URLs.
const tax1099Row = z.object({
  key: text, vendorId: text.nullable(), payeeId: text.nullable(), label: text.nullable(),
  status: z.enum(['READY', 'MISSING_W9', 'MISSING_TIN', 'MISSING_ADDRESS', 'UNKNOWN_CLASSIFICATION', 'BELOW_THRESHOLD', 'EXEMPT', 'UNLINKED_PAYEE_REVIEW']),
  total: money, excludedNetwork: money, tinStatus: z.enum(['PRESENT', 'MISSING']).nullable(),
  candidateLines: z.number().int(), excludedLines: z.number().int(),
})
const tax1099Preview = z.object({
  taxYear: z.number().int(), threshold: money, disclaimer: text,
  scopeSource: z.enum(['TAX_CLOSE', 'ALL_ACCOUNTS']), accountCount: z.number().int(),
  rows: z.array(tax1099Row),
  totals: z.object({ candidate: money, excludedNetwork: money, atOrAboveThreshold: money, ready: money }),
})
const debtSplitPreviewLine = z.object({
  transactionId: text, date: day, amount: money, principal: money, interest: money, escrow: money, flags: z.array(text),
})
const debtSplitPreview = z.object({
  debtId: text, debtLabel: text, mode: z.enum(['ANCHORED', 'FIXED']),
  window: z.object({
    anchorFromDate: text, anchorToDate: text, openingBalance: money, closingBalance: money,
    principal: money, payments: money, interest: money, escrow: money,
  }).nullable(),
  payments: z.array(debtSplitPreviewLine),
  trueUp: z.object({ interest1098: money, adjustment: money, appliedToTransactionId: text }).nullable(),
  totals: z.object({ principal: money, interest: money, escrow: money, payments: money }),
})
const escrowAnchorComparison = z.object({
  date: day, servicerBalance: money, computedBalance: money, mismatch: money, matches: z.boolean(),
})
const escrowRollforward = z.object({
  debtId: text, debtLabel: text, taxYear: z.number().int(), currency: text, workspaceId: text.nullable(), projectId: text.nullable().optional(),
  opening: money, increases: money, disbursements: money, refunds: money, adjustments: money, closing: money,
  disbursementsByKind: z.object({ tax: money, insurance: money, pmi: money, hoa: money, other: money }),
  negativeClosing: z.boolean(), entryCount: z.number().int(),
  /** ES-R4: latest servicer anchor on/before the tax-year end, compared at its own date; null when none recorded. */
  anchor: escrowAnchorComparison.nullable(),
  anchorComparisons: z.array(escrowAnchorComparison),
})
const debtSplitBatchSummary = z.object({
  id: text, debtId: text, status: z.enum(['pending', 'applied', 'discarded', 'expired']),
  selectedCount: z.number().int(), changedCount: z.number().int(), reviewPath: text, appUrl: text.optional(),
  expiresAt: text, resolvedAt: text.nullable(),
})
const debtSplitBatchReview = z.object({
  summary: debtSplitBatchSummary, reviewVersion: text, isStale: z.boolean(), debtLabel: text,
  meta: z.object({
    mode: z.enum(['ANCHORED', 'FIXED']), scheduledPaymentCents: z.number().int(), rateMilliPct: z.number().int(),
    anchorFromDate: text.nullable(), anchorToDate: text.nullable(),
    openingBalanceCents: z.number().int().nullable(), closingBalanceCents: z.number().int().nullable(),
    windowPrincipalCents: z.number().int().nullable(), windowInterestCents: z.number().int().nullable(),
    interest1098Cents: z.number().int().nullable(), trueUpAdjustmentCents: z.number().int().nullable(),
    excessAsPrincipal: z.boolean(),
    escrowMode: z.enum(['FIXED_MONTHLY', 'PER_PAYMENT_OVERRIDE']).optional(),
    scheduledEscrowCents: z.number().int().nullable().optional(),
    escrowCategoryId: text.nullable().optional(),
  }),
  rows: z.array(z.object({
    transactionId: text, date: day, amount: money, description: text, odd: z.boolean(),
    lines: z.array(z.object({
      kind: z.enum(['PRINCIPAL', 'INTEREST', 'ESCROW']), amount: money,
      categoryName: text.nullable(), projectName: text.nullable(),
    })),
  })),
})
const payeeVendorLink = z.object({ payeeId: text, vendorId: text.nullable() })
const vendorTaxProfile = z.object({
  id: text, name: text, taxClassification: z.enum(TAX_CLASSIFICATION_VALUES),
  isAttorney: z.boolean(), is1099Trackable: z.boolean(), mailingAddress: text.nullable(),
  tinStatus: z.enum(['PRESENT', 'MISSING']),
})
const vendorCreated = vendorTaxProfile.extend({ linkedPayeeId: text.nullable() })
const vendorSummary = z.object({
  id: text, name: text, taxClassification: z.enum(TAX_CLASSIFICATION_VALUES),
  isAttorney: z.boolean(), is1099Trackable: z.boolean(),
  tinStatus: z.enum(['PRESENT', 'MISSING']),
})
const currencyTotal = z.object({
  currency: text, inflow: money, outflow: money, net: money, count: z.number().int(),
})
const ruleScope = z.object({
  dateFrom: day, dateTo: day, accountIds: z.array(text),
  projectId: text.nullable().optional(), currency: text.optional(),
  amountMin: money.optional(), amountMax: money.optional(),
  categoryState: z.enum(['uncategorized', 'current', 'legacy']).optional(),
})
const ruleExample = z.object({
  id: text, accountId: text, date: day, amount: money, currency: text,
  description: text, descriptionTruncated: z.boolean(),
  categoryState: z.enum(['uncategorized', 'current', 'legacy']),
})
const exportScope = z.object({
  dateFrom: day, dateTo: day, accountIds: z.array(text), projectId: text.nullable().optional(),
  businessOnly: z.boolean().optional(),
})
const exportCurrencies = z.array(z.object({
  currency: text,
  all: currencyTotal.omit({ currency: true }),
  excludingCategorizedTransfers: currencyTotal.omit({ currency: true }),
  excludingTransfersAndSettlements: currencyTotal.omit({ currency: true }),
}))
const exportCategoryTotal = z.object({
  currency: text, key: text, id: text.nullable(), label: text,
  inflow: money, outflow: money, net: money, count: z.number().int(),
})
const exportPivotTable = z.object({
  sheetName: text, rowLabel: text, columnLabel: text, currency: text,
  rowKeys: z.array(text), columnKeys: z.array(text),
  cells: z.array(z.array(money)), rowTotals: z.array(money), columnTotals: z.array(money), total: money,
})
const exportException = z.object({
  transactionId: text, code: z.enum(['UNCATEGORIZED', 'CATEGORIZED_TRANSFER', 'PENDING_INVOICE_MATCH']),
})
const coverage = z.object({
  accountId: text, accountName: text, currency: text, lastImportAt: timestamp.nullable(),
  rowCount: z.number().int(), firstObservedDate: day.nullable(), lastObservedDate: day.nullable(),
  reconciliationStatus: z.literal('not_verified'),
})
const invoice = z.object({
  id: text, invoiceNumber: text,
  status: z.enum(['DRAFT', 'SENT', 'PARTIAL', 'PAID', 'OVERDUE', 'VOID']),
  issueDate: day, dueDate: day, currency: text,
  total: money, paid: money, outstanding: money, overdue: z.boolean(),
  party: z.object({
    type: z.enum(['client', 'tenant', 'applicant']).nullable(),
    id: text.nullable(), name: text.nullable(),
  }),
  projectId: text.nullable(),
})
const bill = z.object({
  id: text, billNumber: text.nullable(),
  status: z.enum(['RECEIVED', 'APPROVED', 'PAID', 'VOID']),
  source: z.enum(['WORK_ORDER', 'MANUAL', 'EMAIL']),
  workOrderId: text.nullable(), projectId: text.nullable(), vendorId: text, vendorName: text,
  amount: money, currency: z.null(), currencyKnown: z.literal(false),
  issueDate: day, dueDate: day.nullable(), paidDate: day.nullable(), overdue: z.boolean(),
  transaction: linkedId,
})
const directBill = z.object({
  id: text, billNumber: text.nullable(),
  status: z.enum(['RECEIVED', 'APPROVED', 'PAID', 'VOID']),
  source: z.enum(['WORK_ORDER', 'MANUAL', 'EMAIL']),
  workOrderId: text.nullable(), projectId: text.nullable(),
  vendorId: text, vendorName: text, amount: money,
  issueDate: day, dueDate: day.nullable(), paidDate: day.nullable(), notes: text.nullable(),
})
const workOrder = z.object({
  id: text, projectId: text, vendorId: text.nullable(), vendorName: text.nullable(),
  status: z.enum(['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'BILLED', 'PAID', 'CANCELLED']),
  agreedCost: money.nullable(), currency: z.null(), currencyKnown: z.literal(false),
  scheduledDate: day.nullable(), completedDate: day.nullable(), createdAt: timestamp,
})
const receipt = z.object({
  id: text,
  status: z.enum(['PROCESSING', 'NEEDS_REVIEW', 'READY', 'INVOICED', 'FAILED']),
  source: z.enum(['UPLOAD', 'EMAIL', 'CAPTURE']),
  createdAt: timestamp, sizeKb: z.number(), mimeType: text, ocrPresent: z.boolean(),
  transaction: linkedId, invoice: linkedId, projectId: text.nullable(),
})
const job = z.object({
  id: text, name: text,
  status: z.enum(['DRAFT', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'CANCELLED']),
  projectId: text, projectName: text, clientProfileId: text, clientName: text.nullable(),
  budgetAmount: money.nullable(), startDate: day.nullable(), endDate: day.nullable(),
  billingType: z.enum(['HOURLY', 'FIXED', 'RETAINER', 'MILESTONE']).nullable(),
  defaultRate: money.nullable(), createdAt: timestamp, updatedAt: timestamp,
})
const timeEntry = z.object({
  id: text, date: day, minutes: z.number().int(), description: text, billable: z.boolean(),
  rate: money.nullable(), projectId: text, jobId: text.nullable(), jobName: text.nullable(),
  createdAt: timestamp, updatedAt: timestamp,
})
const quote = z.object({
  id: text, quoteNumber: text, title: text,
  status: z.enum(['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'SUPERSEDED', 'AMENDED', 'INVOICED']),
  version: z.number().int(), currency: text, validUntil: day.nullable(), totalQuoted: money.nullable(),
  sentAt: timestamp.nullable(), signedAt: timestamp.nullable(), isAmendment: z.boolean(),
  jobId: text, jobName: text, clientProfileId: text, projectId: text, projectName: text,
  createdAt: timestamp, updatedAt: timestamp,
})
const quoteDetail = quote.extend({
  sections: z.array(z.object({
    id: text, name: text, sortOrder: z.number().int(),
    items: z.array(z.object({
      id: text, description: text, quantity: text, unit: text.nullable(),
      unitPrice: money, isOptional: z.boolean(), sortOrder: z.number().int(),
    })),
  })),
})

const propertyTotal = z.object({
  workspaceId: text, projectId: text.optional(), rentIncomeCents: z.number().int(), expenseCents: z.number().int(), refundableDepositCents: z.number().int(),
})
const depositBalance = z.object({ depositRef: text, deltaCents: z.number().int() })
const allocationEffects = z.object({
  rentIncomeCents: z.number().int(), expenseCents: z.number().int(), refundableDepositCents: z.number().int(),
  excludedCents: z.number().int(), unresolvedCents: z.number().int(),
  propertyTotals: z.array(propertyTotal), depositBalances: z.array(depositBalance),
})
const bridgeBucket = z.object({
  inflowCents: z.number().int(), outflowCents: z.number().int(), netCents: z.number().int(), count: z.number().int(),
})
const bridge = z.object({
  buckets: z.object({ candidate: bridgeBucket, excluded: bridgeBucket, unresolved: bridgeBucket }),
  candidateIncomeCents: z.number().int(), candidateExpenseCents: z.number().int(),
  grossNetCents: z.number().int(), accountedNetCents: z.number().int(), unresolvedNetCents: z.number().int(),
  ties: z.boolean(), violations: z.array(text),
})
const periodStatus = z.enum(['unverified', 'reconciled', 'owner_attested', 'needs_review', 'mismatched'])
const closeStatus = z.object({
  closeId: text, taxYear: z.number().int(), workspaceId: text.nullable(), projectId: text.nullable().optional(),
  status: z.enum(['DRAFT', 'RECONCILED', 'NEEDS_REVIEW']),
  periods: z.array(z.object({ periodId: text, accountId: text, period: text, currency: text, status: periodStatus })),
  counts: z.object({
    unverified: z.number().int(), reconciled: z.number().int(), owner_attested: z.number().int(),
    needs_review: z.number().int(), mismatched: z.number().int(),
  }),
})
const unresolvedItem = z.object({ transactionId: text, amountCents: z.number().int(), reason: text })
const projectedCloseSummary = z.object({
  confirmed: z.literal(false), disclaimer: text,
  projectedRentIncomeCents: z.number().int(), projectedExpenseCents: z.number().int(),
  projectedExcludedCents: z.number().int(), readyToAllocateNowCount: z.number().int(),
  unlockableWithFilingOwnerCount: z.number().int(), blockedByUnattributedProjectCount: z.number().int(),
  blockedByGuardrailCount: z.number().int(),
})
const scheduleELineRow = z.object({
  lineCode: text, lineNumber: z.number().int(), label: text,
  directCashCents: z.number().int(), directNonCashCents: z.number().int(),
  proratedOverheadCents: z.number().int(), totalCents: z.number().int(),
})
const line19DetailRow = z.object({
  workspaceId: text, projectId: text.optional(), description: text,
  directCashCents: z.number().int(), directNonCashCents: z.number().int(),
  proratedOverheadCents: z.number().int(), totalCents: z.number().int(),
})
const propertyScheduleE = z.object({
  workspaceId: text, projectId: text.optional(), lines: z.array(scheduleELineRow), line19Detail: z.array(line19DetailRow),
  line20TotalExpensesCents: z.number().int(), line21CandidateNetCents: z.number().int(),
})
const scheduleEWorkpaper = z.object({
  disclaimer: text, properties: z.array(propertyScheduleE), sharedOverhead: propertyScheduleE.nullable(),
})
const prorationPoolEntry = z.object({
  lineCode: text, description: text.nullable(), totalCents: z.number().int(),
})
const prorationAllocation = z.object({
  workspaceId: text, projectId: text.optional(), lineCode: text, description: text.nullable(), amountCents: z.number().int(),
})
const prorationResult = z.object({
  method: text, timeWeighted: z.boolean(), includeLand: z.boolean(),
  weights: z.array(z.object({ workspaceId: text, projectId: text.optional(), weight: text, daysOwned: z.number().int() })),
  allocations: z.array(prorationAllocation), pool: z.array(prorationPoolEntry), warnings: z.array(text),
})
const prorationScheduleOutput = z.union([
  prorationResult.extend({ revision: z.number().int() }),
  z.object({ revision: z.number().int(), method: text, error: text }),
])
const fixedAsset = z.object({
  id: text, workspaceId: text.nullable(), projectId: text.nullable().optional(), name: text, assetClass: text, method: text, convention: text,
  recoveryMonths: z.number().int().nullable(), currency: text, placedInServiceDate: day,
  costBasisCents: z.number().int(), section179Cents: z.number().int(), bonusPct: z.number().int(),
  electionSource: text.nullable(), priorAccumulatedDepreciationCents: z.number().int(),
  priorAsOfDate: day.nullable(), disposedDate: day.nullable(), saleProceedsCents: z.number().int().nullable(),
  provenance: text, evidence: text.nullable(), createdAt: timestamp, updatedAt: timestamp,
  depreciationEntryCount: z.number().int().optional(),
})
const depreciationSchedulePreview = z.object({
  asset: fixedAsset,
  schedule: z.object({
    assetClass: text, method: text, convention: text, recoveryMonths: z.number().int().nullable(),
    costBasisCents: z.number().int(), section179Cents: z.number().int(), bonusCents: z.number().int(),
    depreciableBasisCents: z.number().int(), priorCarryoverCents: z.number().int(),
    rows: z.array(z.object({ year: z.number().int(), amountCents: z.number().int() })),
    totalScheduledCents: z.number().int(), disclaimer: text,
  }),
  midQuarter: z.object({
    required: z.boolean(), code: text.nullable(), taxYear: z.number().int(),
    totalNonRealBasisCents: z.number().int(), q4BasisCents: z.number().int(),
  }),
})
const mileageTrip = z.object({
  id: text, workspaceId: text.nullable(), projectId: text.nullable().optional(), date: day, origin: text, destination: text, purpose: text,
  miles: text, milesHundredths: z.number().int(), roundTrip: z.boolean(), vehicleLabel: text,
  recordedAs: text, provenance: text, notes: text.nullable(), createdAt: timestamp, updatedAt: timestamp,
})
const mileageSummary = z.object({
  totalCents: z.number().int(),
  periods: z.array(z.object({
    workspaceId: text.nullable(), projectId: text.nullable().optional(), rateFrom: day, rateTo: day, rateTenthCents: z.number().int(),
    effectiveMilesHundredths: z.number().int(), deductionCents: z.number().int(), tripCount: z.number().int(),
  })),
  tripCount: z.number().int(),
})
const prorationPolicyOutput = z.looseObject({
  method: text, targetWorkspaceIds: z.array(text), targetProjectIds: z.array(text).optional(),
  customWeights: z.record(text, z.number()).nullable().optional(),
  timeWeighted: z.boolean().optional(), includeLand: z.boolean().optional(),
  revision: z.number().int().optional(),
})
const triageAccount = z.object({
  accountId: text, name: text, type: text, currency: text, rowCount: z.number().int(),
  totalInflowCents: z.number().int(), totalOutflowCents: z.number().int(),
  firstDate: day.nullable(), lastDate: day.nullable(), sampleDates: z.array(day),
  looksLikeSequentialFixture: z.boolean(),
})
const scopeTriage = z.object({
  taxYear: z.number().int(),
  active: z.array(triageAccount), lowActivity: z.array(triageAccount), zeroActivity: z.array(triageAccount),
  recommendedAccountIds: z.array(text),
  existingCloses: z.array(z.object({
    closeId: text, status: text, workspaceId: text.nullable(), projectId: text.nullable().optional(), filingOwner: text.nullable(),
    accountCount: z.number().int(), includedLowActivityAccountIds: z.array(text),
    includedZeroActivityAccountIds: z.array(text), potentialPrunablePeriods: z.number().int(),
  })),
  workspaceClues: z.array(z.object({
    workspaceId: text, projectId: text.optional(), name: text, code: text, ledgerRows: z.number().int(),
  })),
})
const closeSummary = z.object({
  id: text, taxYear: z.number().int(), workspaceId: text.nullable(), projectId: text.nullable().optional(), filingOwner: text.nullable(),
  propertyOwners: z.record(text, text).nullable(),
  accountIds: z.array(text), status: z.enum(['DRAFT', 'RECONCILED', 'NEEDS_REVIEW']),
  createdAt: timestamp, updatedAt: timestamp,
})
const taxCloseUpdate = closeSummary.extend({
  addedAccountIds: z.array(text), removedAccountIds: z.array(text),
  seededPeriods: z.number().int(), removedPeriods: z.number().int(),
})
const allocationInputLine = z.object({
  amountCents: z.number().int(),
  treatment: z.enum(['rent_income', 'refundable_deposit', 'expense', 'excluded', 'unresolved']),
  workspaceId: text.nullable().optional(), projectId: text.nullable().optional(), filingOwner: text.nullable().optional(),
  tenantRef: text.nullable().optional(), depositRef: text.nullable().optional(), evidenceRef: text.nullable().optional(),
})
const closeTransactionRow = z.object({
  splitRevision: z.number().int().optional(),
  splits: z.array(splitStateLine.omit({ amount: true }).extend({ amountCents: z.number().int() })).optional(),
  id: text, accountId: text, accountName: text, date: day, amountCents: z.number().int(),
  description: text, currency: text,
  allocation: z.object({
    version: z.number().int(), revision: z.number().int(), lines: z.array(allocationInputLine),
  }).nullable(),
})
const proposedMatch = z.object({
  kind: z.enum(['TRANSFER', 'CARD_SETTLEMENT']),
  fromTransactionId: text, toTransactionId: text,
  matchedCents: z.number().int(), remainderCents: z.number().int(),
})
const snapshotSummary = z.object({
  id: text, revision: z.number().int(), contentHash: text, isDraft: z.boolean(),
  taxMapVersion: text, createdAt: timestamp,
})
const reviewStageSummary = z.object({
  id: text, label: text, reviewed: z.boolean(), pending: z.number().int(), forPreparer: z.number().int(),
})
const nextAction = z.object({
  kind: z.enum(['statement_coverage', 'filing_ownership', 'bridge_review', 'movement_review', 'allocation_review', 'deposit_substantiation']),
  action: text, reason: text, evidence: z.array(text),
  resolution: z.enum(['user_or_app', 'mcp_review']),
})
const priorityStatementAccount = z.object({
  accountId: text, accountName: text, months: z.array(text), ledgerRowsInThoseMonths: z.number().int(),
}).nullable()
const periodDetail = z.object({
  preview: z.object({
    basis: z.enum(['owner_attested', 'bank_comparison', 'missing_statement']),
    status: periodStatus, storedStatus: periodStatus, staleAgainstStoredStatus: z.boolean(),
    asOf: timestamp, statementProvided: z.boolean(),
    statementActivityCents: z.number().int(), ledgerActivityCents: z.number().int(),
    openingBalanceCents: z.number().int(), closingBalanceCents: z.number().int(),
    expectedClosingCents: z.number().int(), balanceDifferenceCents: z.number().int(), balanceTies: z.boolean(),
    matches: z.array(z.object({ statementLineId: text, ledgerEntryId: text })),
    unmatchedStatementLineIds: z.array(text), unmatchedLedgerEntryIds: z.array(text),
    unexplainedLedgerEntryIds: z.array(text),
    timingItems: z.array(z.object({
      id: text.nullable(), amountCents: z.number().int(), reason: text,
      cleared: z.boolean(), explainsLedgerEntryId: text.nullable(),
    })),
    unexplainedDifferenceCents: z.number().int(), reasons: z.array(text),
  }).optional(),
  periodId: text, closeId: text, accountId: text, period: text, currency: text, status: periodStatus,
  openingBalanceCents: z.number().int(), closingBalanceCents: z.number().int(), statementActivityCents: z.number().int(),
  attestationKind: z.enum(['ZERO_ACTIVITY', 'CLOSED_ACCOUNT', 'BALANCE_DECLARED']).nullable(),
  attestationNote: text.nullable(), attestedAt: timestamp.nullable(), attestedVia: text.nullable(),
  sourceEvidence: text.nullable(),
  lines: z.array(z.object({ id: text, date: day, amountCents: z.number().int(), reference: text.nullable(), transactionId: text.nullable() })),
  timingItems: z.array(z.object({
    id: text, amountCents: z.number().int(), reason: text,
    state: z.enum(['OUTSTANDING', 'CLEARED']), clearedTransactionId: text.nullable(),
  })),
  ledgerEntries: z.array(z.object({ id: text, date: day, amountCents: z.number().int(), description: text })),
})
const propertySide = z.object({ projectId: text.nullable(), projectName: text.nullable() })
const closeImpactEntry = z.object({
  closeId: text, taxYear: z.number().int(),
  allocationProjects: z.array(z.object({ projectId: text, projectName: text.nullable() })),
})

// ── Interim financial statements ────────────────────────────────────────────
const statementSetSummary = z.object({
  id: text, entityName: text, basis: text, fiscalYear: z.number().int(), asOfDate: day,
  currency: text, accountIds: z.array(text), personalWorkspaceIds: z.array(text), personalProjectIds: z.array(text).optional(),
  comparatives: z.array(text), includeDepreciation: z.boolean(),
  status: z.enum(['DRAFT', 'ISSUED']), latestRevision: z.number().int().nullable(), updatedAt: timestamp,
})
const statementAnchor = z.object({
  id: text, accountId: text, date: day, balance: money,
  source: z.enum(['STATEMENT', 'ONLINE_BALANCE', 'OWNER_DECLARED']),
  evidence: text.nullable(), createdAt: timestamp,
})
const statementDebt = z.object({
  id: text, creditor: text,
  kind: z.enum(['MORTGAGE', 'HELOC', 'TERM_LOAN', 'LINE_OF_CREDIT', 'VEHICLE', 'EQUIPMENT', 'OWNER_LOAN', 'OTHER']),
  workspaceId: text.nullable(), projectId: text.nullable().optional(), currency: text, originalAmount: money.nullable(), originationDate: day.nullable(),
  interestRatePct: z.number().nullable(), monthlyPayment: money.nullable(), maturityDate: day.nullable(),
  collateral: text.nullable(), status: z.enum(['CURRENT', 'PAST_DUE', 'PAID_OFF']), toBeRefinanced: z.boolean(),
  balances: z.array(z.object({ id: text, date: day, balance: money, evidence: text.nullable() })),
})
const statementItem = z.object({
  id: text, workspaceId: text.nullable(), projectId: text.nullable().optional(),
  kind: z.enum(['FIXED_ASSET_COST', 'IMPROVEMENTS', 'ACCUMULATED_DEPRECIATION', 'OTHER_ASSET', 'OTHER_LIABILITY']),
  label: text, date: day, amount: money, currency: text, evidence: text.nullable(),
})
const anchorWrite = z.object({
  id: text, accountId: text, date: day, balance: money,
  source: z.enum(['STATEMENT', 'ONLINE_BALANCE', 'OWNER_DECLARED']), evidence: text.nullable(),
})
const debtBalanceWrite = z.object({ id: text, debtId: text, date: day, balance: money, evidence: text.nullable() })
const itemWrite = z.object({
  id: text, workspaceId: text.nullable(), projectId: text.nullable().optional(),
  kind: z.enum(['FIXED_ASSET_COST', 'IMPROVEMENTS', 'ACCUMULATED_DEPRECIATION', 'OTHER_ASSET', 'OTHER_LIABILITY']),
  label: text, date: day, amount: money, evidence: text.nullable(),
})
const deletedRecord = z.object({ id: text, deleted: z.boolean() })
const statementBlocker = z.object({
  code: text, step: text, subjectKey: text, message: text, amountCents: money.nullable(),
  lineCount: z.number().int().optional(),
  waivable: z.boolean(), waived: z.boolean(), waiverExplanation: text.nullable(),
})
const statementWarning = z.object({ code: text, step: text, subjectKey: text, message: text, amountCents: money.nullable() })
const statementNextAction = z.object({
  code: text, step: text, action: text, reason: text, evidence: z.array(text),
  resolution: z.enum(['user_or_app', 'mcp_review']), amountCents: money.nullable(),
})
const statementsPreview = z.object({
  setId: text, entityName: text, basis: text, fiscalYear: z.number().int(), asOfDate: day, currency: text,
  status: z.enum(['DRAFT', 'ISSUED']), latestRevision: z.number().int().nullable(), ready: z.boolean(),
  steps: z.array(z.object({
    step: text, blockers: z.array(statementBlocker), warnings: z.array(statementWarning), nextActionCount: z.number().int(),
  })),
  nextActions: z.array(statementNextAction),
  incomeStatement: z.unknown(), balanceSheet: z.unknown(), debtSchedule: z.array(z.unknown()),
  differenceAttribution: z.unknown(), scope: z.unknown(),
  scopeDisclosure: z.object({ accounts: text, deposits: text, otherItems: text }),
  bucketTotals: z.record(text, money), grossActivityCents: money,
  taxWarnings: scopedTaxWarningsOutput.optional(),
  comparatives: z.object({ columns: z.array(z.object({ id: z.enum(['CURRENT', 'PRIOR_YTD', 'PRIOR_FY']),
    incomeStatement: z.unknown(), coverageStatus: z.enum(['complete', 'partial', 'empty']), unclassifiedCents: money,
    unclassifiedCount: z.number().int().optional(), unclassifiedAbsCents: money.optional(), coverageGaps: z.array(z.unknown()) })),
  lines: z.array(z.object({ key: text, label: text, kind: z.enum(['group', 'category', 'total']), section: text, currentCents: money,
    priorYtdCents: money.nullable(), priorFyCents: money.nullable(), varianceCents: money.nullable(), variancePctBps: z.number().int().nullable() })),
  issuedPrior: z.object({ revision: z.number().int(), netIncomeCents: money, differenceCents: money, scopeDiffers: z.boolean() }).optional() }).optional(),
})
const statementExport = z.object({
  snapshotId: text, revision: z.number().int(), contentHash: text, isDraft: z.boolean(),
  createdAt: timestamp, downloadPath: text, appUrl: text.optional(),
  totals: z.object({
    revenue: money, operatingExpenses: money, netIncome: money, totalAssets: money,
    totalLiabilities: money, netAssets: money, debtScheduleTotal: money, unreconciledDifference: money,
  }),
})
const ruleDefinition = z.object({
  id: text, name: text, priority: z.number().int(), isActive: z.boolean(), conditions: z.unknown(),
  categoryId: text.nullable(), categoryName: text, payeeId: text.nullable(), projectId: text.nullable(),
  setNotes: text.nullable(), addTags: z.array(text),
})
const savedRule = ruleDefinition.extend({ revision: text, createdAt: timestamp, updatedAt: timestamp })
const ruleChange = {
  operation: z.enum(['create', 'update', 'delete']), ruleId: text, beforeRevision: text.nullable(),
  historicalRowsChanged: z.literal(0),
}
const changeSetSummary = z.object({
  id: text, status: z.enum(['pending', 'applied', 'discarded', 'expired']),
  selectedCount: z.number().int(), changedCount: z.number().int(),
  createdAt: timestamp, expiresAt: timestamp, resolvedAt: timestamp.nullable(), reviewPath: text, appUrl: text.optional(),
})
const ruleChangeSetSummary = changeSetSummary.extend({
  truncated: z.boolean().optional(), remainingCount: z.number().int().optional(), eligibleCount: z.number().int().optional(),
  exceptions: z.object({
    splitCount: z.number().int(), lockedCount: z.number().int(),
    alreadyInTargetCount: z.number().int(), ineligibleCount: z.number().int(),
  }).optional(),
})
const changeSetValues = z.object({
  categoryId: text.nullable(), legacyCategory: text.nullable(), workspaceId: text.nullable(), projectId: text.nullable().optional(),
  categoryName: text.nullable(), projectName: text.nullable(),
})
const changeSetSnapshotRow = z.object({
  id: text, accountId: text, accountName: text, currency: text, date: timestamp, amount: money,
  before: changeSetValues, after: changeSetValues, fingerprint: text,
})
const changeSetReview = z.object({
  summary: changeSetSummary, reviewVersion: text, isStale: z.boolean(),
  rows: z.array(changeSetSnapshotRow),
  groups: z.array(z.object({
    project: z.object({ id: text, name: text }),
    rows: z.array(changeSetSnapshotRow.extend({ confidence: z.enum(['HIGH', 'MEDIUM']), evidence: z.array(text) })),
  })).optional(),
})
const allocationBatchReview = z.object({
  summary: allocationBatchReceiptWithProject,
  reviewVersion: text,
  isStale: z.boolean(),
  groups: z.array(z.object({
    treatment: text, workspaceId: text.nullable(), projectId: text.nullable().optional(), categoryId: text, currency: text,
    offset: z.boolean(), count: z.number().int(), signedAmount: money, exampleIds: z.array(text),
  })),
  exceptions: z.array(z.object({
    transactionId: text, reason: text, currency: text, amount: money, warningCodes: z.array(text).optional(),
  })),
})
const propertyChangeSummary = z.object({
  id: text, status: z.enum(['pending', 'applied', 'discarded', 'expired']),
  createdAt: timestamp, expiresAt: timestamp, resolvedAt: timestamp.nullable(),
  approvalChannel: text.nullable(), reviewPath: text, appUrl: text.optional(),
})
const roleBatchApplyOutput = z.object({ appliedCount: z.number().int() })
const attestStatementPeriodOutput = z.object({
  periodId: text, status: z.enum(['owner_attested', 'mismatched']),
  kind: z.enum(['ZERO_ACTIVITY', 'CLOSED_ACCOUNT', 'BALANCE_DECLARED']),
  ledgerNetCents: z.number().int(),
  expectedClosingBalanceCents: z.number().int().nullable(),
  declaredClosingBalanceCents: z.number().int().nullable(),
  differenceCents: z.number().int().nullable(),
  attestedAt: timestamp.nullable(),
})
const bulkAttestOutput = z.object({
  closeId: text, attestedCount: z.number().int(), skippedWithActivityCount: z.number().int(),
  skippedNonUnverifiedCount: z.number().int(), skippedWithStatementLinesCount: z.number().int(),
})
const payeeMergeSource = z.object({
  payeeId: text, payeeName: text, transactionCount: z.number().int(),
  earliestDate: day.nullable(), latestDate: day.nullable(),
  ruleCount: z.number().int(), suggestionCount: z.number().int(),
  vendorId: text.nullable(), defaultCategoryId: text.nullable(),
})
const payeeMergePreviewOutput = z.object({
  targetPayeeId: text, targetPayeeName: text, targetTransactionCount: z.number().int(),
  targetVendorId: text.nullable(), targetDefaultCategoryId: text.nullable(),
  sources: z.array(payeeMergeSource),
  totalTransactionCount: z.number().int(), totalRuleCount: z.number().int(), totalSuggestionCount: z.number().int(),
  lockedCount: z.number().int(), earliestLockedDate: day.nullable(), vendorConflict: z.boolean(),
  inheritedVendorId: text.nullable(), inheritedDefaultCategoryId: text.nullable(),
  previewHash: text,
})
const payeeMergeReceiptOutput = z.object({
  id: text, targetPayeeId: text, targetPayeeName: text,
  sourcePayeeIds: z.array(text), sourcePayeeNames: z.array(text),
  mergedCount: z.number().int(), previewHash: text, idempotencyKey: text,
  createdAt: timestamp, replayed: z.boolean(),
})

// ── Stage C C7 review handoff (read-only parity) ───────────────────────────
const reviewAccount = z.object({ id: text, name: text, currency: text })
const reviewStatus = z.enum(['IN_PROGRESS', 'COMPLETED', 'COMPLETED_WITH_OPEN_ITEMS'])
const financialReview = z.object({
  id: text, periodStart: day, periodEnd: day, periodLabel: text,
  accountIds: z.array(text), status: reviewStatus,
  completedAt: timestamp.nullable(), lastReviewedAt: timestamp.nullable(), updatedAt: timestamp,
})
const suggestedScope = z.object({
  periodStart: day, periodEnd: day, periodLabel: text, accountIds: z.array(text),
})
const reviewCoverageRow = z.object({
  ...coverageEvidenceFields,
  accountId: text, accountName: text, currency: text,
  rowCountInPeriod: z.number().int(),
  earliestTxDateInPeriod: day.nullable(), latestTxDateInPeriod: day.nullable(),
  latestTxDateOverall: day.nullable(), lastImportAt: timestamp.nullable(),
  hasZeroRowsInPeriod: z.boolean(), hasTrailingGap: z.boolean(),
  reconciliationNote: text,
  statementIntervalTier: z.enum(['observed', 'source-declared', 'reconciled', 'mismatched']).optional(),
  statementInterval: z.object({
    tier: z.enum(['observed', 'source-declared', 'reconciled', 'mismatched']),
    periodStart: text, periodEnd: text,
    source: z.enum(['header', 'statement-period']),
  }).nullable().optional(),
  statementIntervalUnknown: z.boolean().optional(),
  evidence: z.enum(['full', 'unverified', 'mismatched']),
})
const reviewReceiptRow = z.object({
  id: text, actionType: text, summary: text, createdAt: timestamp,
  targetIds: z.array(text), beforeState: z.unknown(), afterState: z.unknown(),
  reversesReceiptId: text.nullable(),
  reversedByReceipt: z.object({ id: text }).nullable().optional(),
  idempotencyKey: text,
})
const reviewTotalsRow = z.object({
  currency: text, transactionCount: z.number().int(), truncated: z.boolean(),
  inflow: money, outflow: money, net: money,
  assignedInflow: money, assignedOutflow: money,
  personalNet: money, overheadNet: money, undecidedLines: z.number().int(),
  undecidedInflow: money, undecidedOutflow: money,
})

/**
 * Legacy Monthly Review outputs (CAP-3 migration). The Review family moved
 * off the `toolOutputs` lookup: descriptors reference these schemas directly.
 * Shapes are unchanged from the entries they replace — including the loose
 * `get_review` object — so existing payloads keep validating identically.
 */
export const listReviewsOutputSchema = z.object({
  accounts: z.array(reviewAccount),
  reviews: z.array(financialReview),
  suggested: suggestedScope,
  statusNote: text,
})
export const getReviewOutputSchema = z.looseObject({
  id: text, status: reviewStatus,
  periodStart: day, periodEnd: day, periodLabel: text, accountIds: z.array(text),
  businessType: z.enum(['personal', 'freelance', 'property']),
  preparedVersion: text, canComplete: z.boolean(),
  openItems: z.number().int(), deferred: z.number().int(), dismissed: z.number().int().optional(),
  lastReviewedAt: timestamp.nullable().optional(), changedSinceReview: z.boolean().optional(), gapCount: z.number().int(),
  statementMismatchCount: z.number().int().optional(),
  coverage: z.array(reviewCoverageRow),
  totals: z.array(reviewTotalsRow),
  queue: z.looseObject({
    groups: z.array(z.unknown()), exceptions: z.array(z.unknown()),
    personal: z.array(z.unknown()), alreadyCategorized: z.array(z.unknown()),
    undecided: z.array(z.unknown()), total: z.number().int(),
    truncated: z.boolean(), warning: text.nullable(),
  }),
  categories: z.array(z.object({ id: text, name: text })),
  receipts: z.array(reviewReceiptRow),
  importBatchIds: z.array(text),
  features: z.looseObject({
    broadBatch: z.boolean(), freelancer: z.boolean().optional(), spendingFx: z.boolean().optional(),
  }),
  reviewPath: text,
})
export const getObservedCoverageOutputSchema = z.object({
  periodStart: day, periodEnd: day, accountIds: z.array(text),
  items: z.array(reviewCoverageRow), coverage: z.array(reviewCoverageRow),
})
export const getReviewReceiptsOutputSchema = z.object({
  items: z.array(reviewReceiptRow), receipts: z.array(reviewReceiptRow),
  nextPage: z.number().int().nullable(), reviewId: text,
})

export const toolTitles: Record<string, string> = {
  list_institutions: 'List institutions',
  list_accounts: 'List accounts',
  create_account: 'Create account',
  update_account: 'Update account',
  list_import_batches: 'List import batches',
  list_projects: 'List projects',
  suggest_property_attribution: 'Suggest property attribution',
  list_tax_warnings: 'List tax warnings',
  propose_property_attribution: 'Propose property attribution',
  get_project: 'Get project',
  update_project: 'Update project',
  list_category_groups: 'List category groups',
  create_category_group: 'Create category group',
  update_category_group: 'Update category group',
  list_categories: 'List categories',
  create_category: 'Create category',
  update_category: 'Update category',
  list_payees: 'List payees',
  create_payee: 'Create payee',
  update_payee: 'Update payee',
  list_transactions: 'List transactions',
  create_transaction: 'Create transaction',
  update_transaction: 'Update transaction',
  get_transaction_splits: 'Get transaction splits',
  set_transaction_splits: 'Set transaction splits',
  preview_debt_payment_splits: 'Preview debt payment splits',
  get_escrow_rollforward: 'Get escrow rollforward',
  propose_debt_payment_splits: 'Propose debt payment splits',
  get_debt_payment_split_batch: 'Get debt payment split batch',
  resolve_debt_payment_split_batch: 'Resolve debt payment split batch',
  preview_1099_readiness: 'Preview 1099 readiness',
  link_payee_to_vendor: 'Link payee to vendor',
  update_vendor_tax_profile: 'Update vendor tax profile',
  create_vendor: 'Create vendor',
  list_vendors: 'List vendors',
  get_vendor: 'Get vendor',
  summarize_transactions: 'Summarize transactions',
  preview_categorization_rule: 'Preview categorization rule',
  list_categorization_rules: 'List saved categorization rules',
  preview_rule_change: 'Preview a saved rule change',
  apply_rule_change: 'Apply a confirmed saved rule change',
  propose_saved_rule_run: 'Propose historical edits from a saved rule',
  preview_finance_export: 'Preview accountant export',
  get_finance_export: 'Get accountant export',
  propose_transaction_change_set: 'Propose transaction change set',
  propose_categorization_rule_change_set: 'Propose categorization rule change set',
  get_transaction_change_set: 'Get transaction change set',
  get_transaction_change_set_review: 'Review transaction change set',
  resolve_transaction_change_set: 'Resolve transaction change set',
  preview_transaction_property_change: 'Preview transaction property change',
  apply_transaction_property_change: 'Apply transaction property change',
  discard_transaction_property_change: 'Discard transaction property change',
  list_invoices: 'List invoices',
  list_bills: 'List bills',
  create_direct_bill: 'Create direct bill',
  list_work_orders: 'List work orders',
  list_receipts: 'List receipts',
  list_jobs: 'List jobs',
  get_job: 'Get job',
  list_time_entries: 'List time entries',
  list_quotes: 'List quotes',
  get_quote: 'Get quote',
  get_close_status: 'Get close status',
  get_close_review_progress: 'Get close review progress',
  preview_allocation: 'Preview allocation',
  preview_bulk_allocation: 'Preview bulk allocation',
  propose_bulk_allocation: 'Propose bulk allocation',
  get_bulk_allocation_batch: 'Review bulk allocation batch',
  resolve_bulk_allocation_batch: 'Resolve bulk allocation batch',
  preview_statement_roles: 'Preview statement roles',
  apply_statement_roles: 'Apply statement roles',
  get_deposit_rollforward: 'Get deposit roll-forward',
  get_period_lock: 'Get period lock',
  preview_tax_close: 'Preview tax close',
  preview_schedule_e: 'Preview Schedule E',
  preview_overhead_proration: 'Preview overhead proration',
  list_fixed_assets: 'List fixed assets',
  preview_depreciation_schedule: 'Preview depreciation schedule',
  create_fixed_asset: 'Create fixed asset',
  list_mileage_trips: 'List mileage trips',
  summarize_mileage: 'Summarize mileage',
  create_mileage_trip: 'Create mileage trip',
  export_tax_close: 'Export tax close',
  apply_allocation: 'Apply allocation',
  freeze_tax_close: 'Freeze tax close',
  list_tax_closes: 'List tax closes',
  create_tax_close: 'Create tax close',
  update_tax_close: 'Update tax close',
  list_close_transactions: 'List close transactions',
  triage_tax_close_scope: 'Triage tax close scope',
  list_close_unresolved_items: 'List close unresolved items',
  propose_close_movements: 'Propose close movements',
  list_close_snapshots: 'List close snapshots',
  get_statement_period_detail: 'Get statement period detail',
  attest_statement_period: 'Attest statement period',
  bulk_attest_zero_activity_periods: 'Bulk attest zero-activity periods',
  preview_payee_merge: 'Preview payee merge',
  apply_payee_merge: 'Apply payee merge',
  apply_movement_match: 'Apply movement match',
  delete_tax_close: 'Delete tax close',
  set_close_review_stage: 'Set close review stage',
  get_tax_close_workflow: 'Get tax close workflow',
  get_tax_intake: 'Get tax intake',
  save_tax_intake: 'Save tax intake',
  list_financial_statement_sets: 'List financial statement sets',
  preview_financial_statements: 'Preview financial statements',
  list_balance_anchors: 'List balance anchors',
  list_debts: 'List debts',
  list_balance_items: 'List balance items',
  create_financial_statement_set: 'Create financial statement set',
  update_financial_statement_set: 'Update financial statement set',
  freeze_financial_statements: 'Freeze financial statements',
  export_financial_statements: 'Export financial statements',
  create_balance_anchor: 'Create balance anchor',
  update_balance_anchor: 'Update balance anchor',
  delete_balance_anchor: 'Delete balance anchor',
  create_debt: 'Create debt',
  update_debt: 'Update debt',
  delete_debt: 'Delete debt',
  create_debt_balance: 'Create debt balance',
  delete_debt_balance: 'Delete debt balance',
  create_balance_item: 'Create balance item',
  update_balance_item: 'Update balance item',
  delete_balance_item: 'Delete balance item',
}

/** Tools with a declared output shape. */
export const toolOutputs: Record<string, z.ZodType> = {
  list_institutions: page(institution),
  list_accounts: page(account),
  create_account: account,
  update_account: account,
  list_import_batches: page(importBatch),
  list_projects: page(project),
  suggest_property_attribution: attributionPreviewOutputWithProject,
  list_tax_warnings: z.union([groupedTaxWarningsOutput, taxWarningsOutput]),
  preview_bulk_allocation: bulkAllocationPreviewOutputWithProject,
  propose_bulk_allocation: allocationBatchReceiptWithProject,
  get_bulk_allocation_batch: allocationBatchReview,
  resolve_bulk_allocation_batch: allocationBatchReceiptWithProject,
  preview_statement_roles: roleBatchPreviewOutput,
  apply_statement_roles: roleBatchApplyOutput,
  get_deposit_rollforward: depositRollforwardOutputWithProject,
  get_period_lock: periodLockStatusOutput,
  propose_property_attribution: changeSetSummary,
  propose_categorization_rule_change_set: ruleChangeSetSummary,
  list_categorization_rules: page(savedRule.extend({ editable: z.boolean() })),
  preview_rule_change: z.object({
    ...ruleChange, before: savedRule.nullable(), after: ruleDefinition.nullable(),
    targets: z.looseObject({}), conflicts: z.array(z.looseObject({ kind: text, ruleId: text, otherRuleId: text })),
    simulation: z.looseObject({ evaluatedCount: z.number().int(), winnerChanges: z.number().int(), actionChanges: z.number().int() }).nullable(),
    scope: z.looseObject({}).nullable(), previewHash: text, expiresAt: timestamp, warning: text,
  }),
  apply_rule_change: z.object({
    ...ruleChange, id: text, requestId: text, afterRevision: text.nullable(), resultingRevision: text.nullable(),
    deleted: z.boolean(), approvalChannel: text, createdAt: timestamp, replayed: z.boolean(), rule: savedRule.nullable(),
  }),
  propose_saved_rule_run: ruleChangeSetSummary.extend({
    ruleId: text, matchedCount: z.number().int().optional(), wonCount: z.number().int().optional(),
    shadowedCount: z.number().int().optional(),
    exceptions: ruleChangeSetSummary.shape.exceptions.unwrap().extend({ unsupportedActionsCount: z.number().int() }).optional(),
  }),
  get_transaction_change_set_review: changeSetReview,
  resolve_transaction_change_set: changeSetSummary,
  discard_transaction_property_change: propertyChangeSummary,
  get_project: project,
  list_category_groups: page(categoryGroup),
  list_categories: page(category),
  list_payees: page(payee),
  list_transactions: page(transaction),
  get_transaction_splits: transactionSplitsState,
  set_transaction_splits: transactionSplitsState,
  preview_debt_payment_splits: debtSplitPreview,
  get_escrow_rollforward: escrowRollforward,
  propose_debt_payment_splits: debtSplitBatchSummary,
  get_debt_payment_split_batch: debtSplitBatchReview,
  resolve_debt_payment_split_batch: debtSplitBatchSummary,
  preview_1099_readiness: tax1099Preview,
  link_payee_to_vendor: payeeVendorLink,
  update_vendor_tax_profile: vendorTaxProfile,
  create_vendor: vendorCreated,
  list_vendors: page(vendorSummary),
  get_vendor: vendorTaxProfile,
  summarize_transactions: z.object({ dateFrom: day, dateTo: day, currencies: z.array(currencyTotal) }),
  preview_categorization_rule: z.object({
    scope: ruleScope, evaluatedCount: z.number().int(), matchCount: z.number().int(),
    examples: z.array(ruleExample), examplesTruncated: z.boolean(), warning: text,
  }),
  preview_finance_export: z.object({
    scope: exportScope, generatedAt: timestamp, rowCount: z.number().int(),
    currencies: exportCurrencies,
    coverage: z.array(coverage), warnings: z.array(text), downloadPath: text, appUrl: text.optional(),
    unresolvedByCurrency: z.array(z.object({
      currency: text, lineCount: z.number().int(), inflow: money, outflow: money,
    })).optional(),
  }),
  get_finance_export: z.object({
    scope: exportScope, generatedAt: timestamp, rowCount: z.number().int(),
    currencies: exportCurrencies, categoryTotals: z.array(exportCategoryTotal),
    pivots: z.array(exportPivotTable), coverage: z.array(coverage),
    warnings: z.array(text), exceptions: z.array(exportException), downloadPath: text, appUrl: text.optional(),
  }),
  list_invoices: page(invoice).extend(warnings),
  list_bills: page(bill).extend(warnings),
  create_direct_bill: directBill,
  list_work_orders: page(workOrder).extend(warnings),
  list_receipts: page(receipt).extend(warnings),
  list_jobs: page(job),
  get_job: job.extend({ description: text.nullable() }),
  list_time_entries: page(timeEntry),
  list_quotes: page(quote),
  get_quote: quoteDetail,
  get_tax_intake: getTaxIntakeOutput,
  save_tax_intake: saveTaxIntakeOutput,
  list_tax_closes: page(closeSummary),
  update_tax_close: taxCloseUpdate,
  list_close_transactions: z.object({
    items: z.array(closeTransactionRow), count: z.number().int(), totalCount: z.number().int(),
    limit: z.number().int(), offset: z.number().int(), nextOffset: z.number().int().nullable(), truncated: z.boolean(),
  }),
  triage_tax_close_scope: scopeTriage,
  list_close_unresolved_items: z.object({
    items: z.array(unresolvedItem), count: z.number().int(), totalCount: z.number().int(),
    limit: z.number().int(), offset: z.number().int(), nextOffset: z.number().int().nullable(), truncated: z.boolean(),
  }),
  propose_close_movements: z.object({
    matches: z.array(proposedMatch), unmatchedTransactionIds: z.array(text),
    alreadyMatchedPairCount: z.number().int(),
  }),
  list_close_snapshots: page(snapshotSummary),
  get_statement_period_detail: periodDetail,
  attest_statement_period: attestStatementPeriodOutput,
  bulk_attest_zero_activity_periods: bulkAttestOutput,
  preview_payee_merge: payeeMergePreviewOutput,
  apply_payee_merge: payeeMergeReceiptOutput,
  get_close_status: closeStatus,
  get_close_review_progress: z.object({
    closeId: text, nextStage: text.nullable(), stages: z.array(reviewStageSummary),
  }),
  set_close_review_stage: z.object({
    revision: z.number().int(), nextStage: text.nullable(), stages: z.array(reviewStageSummary),
  }),
  get_tax_close_workflow: z.object({
    closeId: text, taxYear: z.number().int(), status: text,
    readiness: z.object({
      readyForHandoff: z.boolean(), unresolvedCount: z.number().int(), unreconciledPeriods: z.number().int(),
      ownerAttestedPeriods: z.number().int(),
      candidateIncomeCents: z.number().int(), candidateExpenseCents: z.number().int(),
      snapshotCount: z.number().int(), latestSnapshot: snapshotSummary.nullable(),
    }),
    saved: z.object({ revision: z.number().int(), nextStage: text.nullable(), stages: z.array(reviewStageSummary) }),
    live: z.object({
      stages: z.array(z.object({ stage: text, pending: z.number().int(), blockers: z.array(text), evidence: z.array(text) })),
      totalPending: z.number().int(), readyForHandoff: z.boolean(),
    }),
    nextActions: z.array(nextAction),
    priorityStatementAccount,
    movementReview: z.object({ proposedCount: z.number().int(), refundLabelConflictCount: z.number().int() }),
    projectedSummary: projectedCloseSummary.optional(),
    taxWarnings: groupedScopedTaxWarningsOutput.optional(),
  }),
  delete_tax_close: z.object({ id: text, deleted: z.literal(true) }),
  preview_allocation: z.object({
    transactionId: text, currency: text, sourceAmountCents: z.number().int(), revision: z.number().int(),
    validation: z.object({ ok: z.boolean(), differenceCents: z.number().int(), errors: z.array(text) }),
    proposed: allocationEffects, delta: allocationEffects,
  }),
  preview_tax_close: z.object({
    closeId: text, taxYear: z.number().int(), workspaceId: text.nullable(), projectId: text.nullable().optional(), generatedAt: timestamp,
    reconciliation: closeStatus, bridge,
    propertyTotals: z.array(propertyTotal), depositBalances: z.array(depositBalance),
    sharedOverheadTotals: z.array(propertyTotal).optional(),
    depositUnsubstantiatedCount: z.number().int().optional(),
    nonCashAdjustments: z.array(z.object({ kind: z.literal('DEPOSIT_INCOME'), id: text, date: day, workspaceId: text, projectId: text.optional(),
      amountCents: z.number().int(), currency: text, label: text })).optional(),
    taxWarnings: groupedScopedTaxWarningsOutput.optional(),
    projectedSummary: projectedCloseSummary.optional(),
    scheduleE: scheduleEWorkpaper.optional(),
    prorationSchedule: prorationScheduleOutput.optional(),
    candidateTaxLines: z.object({ rentIncomeCents: z.number().int(), expenseCents: z.number().int() }),
    ownerAttestedPeriods: z.number().int(),
    unresolvedItems: z.array(unresolvedItem), unresolvedCount: z.number().int(),
    nextActions: z.array(nextAction),
    priorityStatementAccount: z.object({
      accountId: text, accountName: text, months: z.array(text), ledgerRowsInThoseMonths: z.number().int(),
    }).nullable(),
    movementReview: z.object({
      proposedCount: z.number().int(), refundLabelConflictCount: z.number().int(),
      refundLabelConflicts: z.array(proposedMatch.extend({ creditAccountId: text, creditDate: day, category: text })),
    }),
  }),
  preview_schedule_e: z.object({
    closeId: text, taxYear: z.number().int(), scheduleE: scheduleEWorkpaper,
    prorationSchedule: prorationScheduleOutput.optional(),
  }),
  preview_overhead_proration: z.object({
    closeId: text,
    policy: prorationPolicyOutput.nullable(),
    result: prorationResult.nullable(),
    error: text.nullable(),
  }),
  list_fixed_assets: page(fixedAsset),
  preview_depreciation_schedule: depreciationSchedulePreview,
  create_fixed_asset: fixedAsset,
  list_mileage_trips: page(mileageTrip),
  summarize_mileage: mileageSummary,
  create_mileage_trip: mileageTrip,
  preview_transaction_property_change: z.object({
    intentId: text, expiresAt: timestamp, before: propertySide, after: propertySide,
    transactionId: text, accountLabel: text, date: day, amount: money, currency: text,
    sideEffects: text, closeImpact: z.array(closeImpactEntry), reviewPath: text, appUrl: text.optional(),
  }),
  list_financial_statement_sets: page(statementSetSummary),
  preview_financial_statements: statementsPreview,
  list_balance_anchors: page(statementAnchor),
  list_debts: page(statementDebt),
  list_balance_items: page(statementItem),
  export_financial_statements: statementExport,
  create_balance_anchor: anchorWrite,
  update_balance_anchor: anchorWrite,
  delete_balance_anchor: deletedRecord,
  create_debt: statementDebt,
  update_debt: statementDebt,
  delete_debt: deletedRecord,
  create_debt_balance: debtBalanceWrite,
  delete_debt_balance: deletedRecord,
  create_balance_item: itemWrite,
  update_balance_item: itemWrite,
  delete_balance_item: deletedRecord,
}
