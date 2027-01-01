import { z } from 'zod'
import { withProjectAlias } from '@/lib/project-fields'
import { distinctVariants } from '@/lib/rules/description-variants'

const id = z.string().min(1).max(200)
const key = z.string().uuid()
const ids = z.array(id).min(1).refine(a => new Set(a).size === a.length, 'Duplicate selection.')
export const IsoDateSchema = z.string().date()
export const CreateReviewBodySchema = z.object({
  periodStart: IsoDateSchema, periodEnd: IsoDateSchema, periodLabel: z.string().trim().min(1).max(60), accountIds: ids,
}).strict()
export const PatchReviewBodySchema = CreateReviewBodySchema.partial().extend({
  status: z.enum(['IN_PROGRESS', 'COMPLETED', 'COMPLETED_WITH_OPEN_ITEMS']).optional(),
  preparedVersion: id.optional(),
}).superRefine((data, ctx) => {
  // Both finish statuses bind the detail the owner actually reviewed;
  // reopening (IN_PROGRESS) and scope/label edits stay version-free.
  if ((data.status === 'COMPLETED' || data.status === 'COMPLETED_WITH_OPEN_ITEMS') && !data.preparedVersion) {
    ctx.addIssue({ code: 'custom', path: ['preparedVersion'], message: 'preparedVersion is required to finish a review.' })
  }
})
export const LinkImportBodySchema = z.object({ importBatchId: id }).strict()
export const StartImportReviewSchema = z.object({ batchIds: ids }).strict()
export const ReviewRefSchema = z.object({ id })
export const PatchReviewItemBodySchema = z.object({
  itemKey: id, itemType: z.enum(['CATEGORY_GROUP', 'RENT_CREDIT_EXCEPTION', 'OUTLIER_TX', 'OVERLAP_AMBIGUOUS', 'UNDECIDED_ASSIGNMENT']),
  disposition: z.enum(['OPEN', 'DEFERRED', 'DISMISSED']),
  version: id,
  note: z.string().trim().max(500).nullable().optional(),
}).strict()
export const RowVersionSchema = z.object({ updatedAt: z.string().datetime(), splitRevision: z.number().int().min(0) })
export const AssignmentCommitBodySchema = z.object({
  reviewId: id.optional(), projectId: id.nullable(), previewVersion: id, idempotencyKey: key,
}).strict()
export const CategoryBatchPreviewBodySchema = z.object({
  transactionIds: ids.refine(a => a.length <= 500), targetCategoryId: id,
  // Property/freelance only: also assign the selection, atomically with the
  // category. Omitted leaves every existing assignment alone.
  projectId: id.optional(),
  // Stage C C5b: read-only existing-rule dry-run. Evaluates active
  // CategorizationRules against the selection; never writes or creates rules.
  dryRun: z.boolean().optional(),
}).strict()
export const CategoryBatchCommitBodySchema = CategoryBatchPreviewBodySchema.extend({
  expectedVersions: z.record(RowVersionSchema), previewVersion: id, idempotencyKey: key,
  // Release 3: opt-in pending rule offer stored on the category receipt.
  // Only accepted while REVIEW_RULES_ENABLED=1 (enforced in the commit).
  offerRule: z.object({
    keyword: z.string().trim().min(1).max(120),
    // Rows the owner was shown but left unchecked (subset of the touched
    // queue items, disjoint from the selection). Server-verified at commit.
    excludedIds: z.array(id).refine(a => new Set(a).size === a.length, 'Duplicate selection.').optional(),
  }).strict().optional(),
})
const assignmentBatch = z.object({
  transactionIds: ids.refine(a => a.length <= 500), projectId: id.nullable(),
}).strict()
export const AssignmentBatchPreviewBodySchema = withProjectAlias(assignmentBatch, 'canonical')
export const AssignmentBatchCommitBodySchema = withProjectAlias(assignmentBatch.extend({
  expectedVersions: z.record(RowVersionSchema), previewVersion: id, idempotencyKey: key,
  offerRule: z.object({
    keyword: z.string().trim().min(1).max(120),
    excludedIds: z.array(id).refine(a => new Set(a).size === a.length, 'Duplicate selection.').optional(),
  }).strict().optional(),
}), 'canonical')
const rent = z.object({ purpose: z.literal('RENT'), transactionId: id, invoiceId: id }).strict()
const deposit = z.object({ purpose: z.literal('REFUNDABLE_DEPOSIT'), transactionId: id, leaseId: id }).strict()
export const RentDecisionPreviewBodySchema = z.discriminatedUnion('purpose', [rent, deposit])
const confirmation = { expectedVersion: RowVersionSchema, previewVersion: id, idempotencyKey: key, itemKey: id.optional() }
export const RentDecisionCommitBodySchema = z.discriminatedUnion('purpose', [
  rent.extend(confirmation), deposit.extend({ ...confirmation, confirmedRefundable: z.literal(true) }),
])
export const ReverseReceiptBodySchema = z.object({ reason: z.string().trim().min(1).max(300), idempotencyKey: key, previewVersion: id }).strict()
// Stage C C3: freelancer invoice follow-up drafts. invoiceId is the only body;
// the account/date scope is derived server-side from the review.
export const InvoiceFollowupBodySchema = z.object({ invoiceId: id }).strict()
// Stage C C4: spending preview. targetCurrency is optional/null for no FX.
// Scope is derived server-side from the review; body never carries scope.
export const SpendingPreviewBodySchema = z.object({
  targetCurrency: z.string().trim().regex(/^[A-Za-z]{3}$/).optional().nullable(),
}).strict()
const text = z.string()

// Mirror these fields in the Zod 4 MCP coverage contract.
const coverageEvidenceFields = {
  statementEvidence: z.object({
    months: z.number().int().nonnegative(), bankReconciled: z.number().int().nonnegative(),
    ownerAttested: z.number().int().nonnegative(), mismatched: z.number().int().nonnegative(),
    unresolved: z.number().int().nonnegative(),
  }).optional(),
  overlappingCloses: z.array(z.object({
    closeId: id, periodId: id, period: text,
    status: z.enum(['UNVERIFIED', 'RECONCILED', 'OWNER_ATTESTED', 'NEEDS_REVIEW', 'MISMATCHED']),
  })).optional(),
  mismatchedClose: z.object({
    closeId: id, periodId: id, period: text,
    status: z.enum(['UNVERIFIED', 'RECONCILED', 'OWNER_ATTESTED', 'NEEDS_REVIEW', 'MISMATCHED']),
  }).optional(),
  evidenceBasisUnavailable: z.boolean().optional(),
  archivedAt: text.nullable().optional(),
  institutionName: text.nullable().optional(),
  bankAccountHint: text.nullable().optional(),
  accountRef: text.optional(),
}
const amount = text.regex(/^-?\d+\.\d{2}$/)
// Release 3 (rules in Review): request bodies and wire contracts.
export const RuleCheckBodySchema = z.object({
  transactionIds: ids.refine(a => a.length <= 500),
}).strict()
const offerOptions = {
  priority: z.number().int().min(1).max(99).default(40),
  // Whether the rule also sets the project recorded on the category receipt.
  includeProject: z.boolean().default(true),
}
const singleKeyword = z.object({ ...offerOptions, keyword: z.string().trim().min(1).max(120) }).strict()
const payeeFields = {
  payeeId: z.string().trim().min(1).max(128),
  variants: z.array(z.string().trim().min(1).max(200)).min(1).max(10)
    .refine(distinctVariants, 'Use distinct description variants.'),
}
const payeeOffer = z.object({ ...offerOptions, ...payeeFields }).strict()
const offerConfirmation = {
  previewVersion: id, previewHash: id, expiresAt: z.string().min(1),
  acknowledgeExcluded: z.boolean(),
}
export const RuleOfferPreviewBodySchema = z.union([singleKeyword, payeeOffer])
export const RuleOfferApplyBodySchema = z.union([singleKeyword.extend(offerConfirmation), payeeOffer.extend(offerConfirmation)])
export const RuleWinnerSchema = z.object({
  ruleId: id, ruleName: text, priority: z.number(), categoryId: id.nullable(),
  categoryName: text.nullable(), transactionIds: id.array(), setsProject: z.boolean(),
  projectName: text.nullable(), setsPayee: z.boolean(),
  // Set only when setsProject is true.
  projectId: id.nullable().optional(),
})
export const RuleCheckSchema = z.object({
  activeRuleCount: z.number(), evaluatedIds: id.array(), winners: RuleWinnerSchema.array(),
  suggestedKeyword: text.nullable(),
})
const ruleOfferExcludedRow = z.object({ id, date: IsoDateSchema, description: text, amount, currency: text })
const ruleOfferDisplaced = z.object({
  ruleName: text, categoryName: text.nullable(), projectName: text.nullable(),
  losesProject: z.boolean(), count: z.number(),
  // The proposed rule sets a different project than the displaced rule did.
  changesProject: z.boolean().optional(),
  priority: z.number().optional(), payeeName: text.nullable().optional(),
  setsNotes: z.boolean().optional(), addsTags: z.boolean().optional(),
})
const ruleOfferCompeting = z.object({ ruleName: text, priority: z.number(), count: z.number() })
export const RuleOfferPreviewSchema = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ready'), keyword: text, priority: z.number(), categoryName: text,
    payee: z.object({ ...payeeFields, name: text }).optional(),
    impact: z.object({ evaluatedCount: z.number(), matches: z.number(), wins: z.number() }).optional(),
    selectedCount: z.number(), matchedSelectedCount: z.number(), excludedMatches: ruleOfferExcludedRow.array(),
    displaced: ruleOfferDisplaced.array(), competing: ruleOfferCompeting.array(),
    previewVersion: id, previewHash: text, expiresAt: text,
    // projectName: what the rule will set (null when none or left out).
    // receiptProjectName: the project on the category receipt, if any.
    projectName: text.nullable().optional(), receiptProjectName: text.nullable().optional(),
  }),
  z.object({ status: z.literal('equivalent'), ruleId: id, ruleName: text, isActive: z.boolean() }),
  z.object({ status: z.literal('saved'), ruleId: id, isActive: z.boolean(), keyword: text, differs: z.boolean() }),
  z.object({ status: z.literal('deleted'), ruleId: id }),
])
export const RuleOfferResultSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('saved'), ruleId: id, isActive: z.boolean(), keyword: text, differs: z.boolean() }),
  z.object({ status: z.literal('declined') }),
  z.object({ status: z.literal('deleted'), ruleId: id }),
])
export type RuleCheck = z.infer<typeof RuleCheckSchema>
export type RuleWinner = z.infer<typeof RuleWinnerSchema>
export type RuleOfferPreview = z.infer<typeof RuleOfferPreviewSchema>
export type RuleOfferPreviewReady = Extract<RuleOfferPreview, { status: 'ready' }>
export type RuleOfferResult = z.infer<typeof RuleOfferResultSchema>
export type RuleCheckInput = z.infer<typeof RuleCheckBodySchema>
export type RuleOfferPreviewInput = z.infer<typeof RuleOfferPreviewBodySchema>
export type RuleOfferApplyInput = z.infer<typeof RuleOfferApplyBodySchema>
export type ScopeInput = z.infer<typeof CreateReviewBodySchema>
export type ItemInput = z.infer<typeof PatchReviewItemBodySchema>
export type ReviewPatch = z.infer<typeof PatchReviewBodySchema>
export type AssignmentInput = z.infer<typeof AssignmentCommitBodySchema>
export type CategoryInput = z.infer<typeof CategoryBatchPreviewBodySchema>
export type CategoryCommit = z.infer<typeof CategoryBatchCommitBodySchema>
export type AssignmentBatchInput = z.infer<typeof AssignmentBatchPreviewBodySchema>
export type AssignmentBatchCommit = z.infer<typeof AssignmentBatchCommitBodySchema>
export type RentInput = z.infer<typeof RentDecisionPreviewBodySchema>
export type RentCommit = z.infer<typeof RentDecisionCommitBodySchema>
export type ReverseInput = z.infer<typeof ReverseReceiptBodySchema>

// Wire contracts: calendar dates and decimal strings stay lossless in the browser.
const named = z.object({ id, name: text })
const status = z.enum(['IN_PROGRESS', 'COMPLETED', 'COMPLETED_WITH_OPEN_ITEMS'])
export const ReviewSchema = CreateReviewBodySchema.extend({ id, status, completedAt: text.nullable(), updatedAt: text })
export const ReviewListSchema = z.object({
  accounts: named.extend({ currency: text, institution: text, type: text, archived: z.boolean() }).array(),
  reviews: ReviewSchema.array(),
  suggested: CreateReviewBodySchema.pick({ periodStart: true, periodEnd: true, periodLabel: true }),
})
export type ReviewList = z.infer<typeof ReviewListSchema>
export const ScopePreviewSchema = z.object({
  periodStart: IsoDateSchema, periodEnd: IsoDateSchema,
  accounts: z.array(z.object({
    id, rowCount: z.number().int().nonnegative(), previous: z.boolean(), suggested: z.boolean(),
  })),
})
export type ScopePreview = z.infer<typeof ScopePreviewSchema>
export const ReceiptSchema = z.object({
  id, actionType: text, summary: text, createdAt: text, idempotencyKey: key, targetIds: id.array(),
  reversesReceiptId: id.nullable(), reversedByReceipt: z.object({ id }).nullable().optional(),
  beforeState: z.record(z.unknown()), afterState: z.record(z.unknown()),
})
const side = z.object({ projectId: id.nullable(), name: text, role: text.nullable() })
export const AssignmentBatchChoicesSchema = z.object({
  reviewId: id, businessType: z.enum(['personal', 'freelance', 'property']),
  choices: side.extend({ effect: text }).array(),
})
export const AssignmentBatchPreviewSchema = z.object({
  reviewId: id, previewVersion: id, targetProjectId: id.nullable(), targetName: text, targetRole: text.nullable(),
  businessType: z.enum(['personal', 'freelance', 'property']), totalSelected: z.number(), eligibleCount: z.number(),
  blockedRows: z.object({ id, reason: text, description: text }).array(),
  currencyTotals: z.object({ currency: text, count: z.number(), totalAmount: amount }).array(),
  pendingSuggestionCount: z.number(), impact: z.object({ closeId: id, taxYear: z.number() }).array(),
  expectedVersions: z.record(RowVersionSchema),
})
export const AssignmentPreviewSchema = z.object({
  transactionId: id, date: IsoDateSchema, description: text, amount, account: text, currency: text, category: text.nullable(),
  current: side, blocked: text.nullable(), pendingSuggestions: z.number(), businessType: z.enum(['property', 'freelance', 'personal']).nullable(),
  projects: named.extend({ type: z.enum(['CLIENT', 'PROPERTY', 'OTHER']), isActive: z.boolean(),
    accountingRole: z.enum(['STANDARD', 'SHARED_OVERHEAD', 'PERSONAL', 'UNATTRIBUTED']) }).array(),
  choices: side.extend({ effect: text, previewVersion: id }).array(),
  impact: z.object({ closeId: id, taxYear: z.number() }).array(),
})
export const CategoryPreviewSchema = z.object({
  itemKey: id, itemKeys: id.array().optional(), previewVersion: id, eligibleCount: z.number(), excludedCount: z.number(), totalAmount: amount,
  currency: text, targetCategoryId: id, targetCategoryName: text, expectedVersions: z.record(RowVersionSchema),
  blockedRows: z.object({ id, reason: text }).array(),
  undecidedAssignmentCount: z.number(),
  // Present when a projectId was requested.
  targetProjectId: id.nullable().optional(), targetProjectName: text.nullable().optional(),
  // Eligible entries whose existing, different assignment will be replaced.
  reassignCount: z.number().optional(),
  impact: z.object({ closeId: id, taxYear: z.number() }).array().optional(),
  pendingSuggestionCount: z.number().optional(),
  // Read-only existing-rule dry-run (C5b dryRun:true). Informational only:
  // never writes, never creates rules, never infers a category or assignment.
  ruleDryRun: z.object({
    activeRuleCount: z.number(), evaluatedCount: z.number(), matchedCount: z.number(), unmatchedCount: z.number(),
    samples: z.object({
      id, ruleId: id.nullable(), ruleName: text.nullable(), categoryName: text.nullable(), projectId: id.nullable(),
    }).array(),
  }).nullable().optional(),
})
const charge = z.object({ invoiceId: id, invoiceNumber: text, period: text, currency: text, charged: amount, paid: amount,
  outstanding: amount, status: text, manualPayment: z.boolean(), overdue: z.boolean(), dueDate: IsoDateSchema })
const unit = z.object({ leaseId: id, propertyName: text, projectId: id, unitLabel: text, currency: text })
export const RentPreviewSchema = unit.extend({
  transactionId: id, date: IsoDateSchema, description: text, amount, account: text, itemKey: id, expectedVersion: RowVersionSchema,
  previewVersion: id, invoiceId: id.nullable(), charges: charge.array(), beforeBalance: amount, afterBalance: amount,
  rentBefore: amount.nullable(), rentAfter: amount.nullable(), conflicts: text.array(), warnings: text.array(), effect: text,
})
export const CorrectionPreviewSchema = z.object({ original: text, effect: text, previewVersion: id })
// Stage C C3: freelancer follow-up draft contracts (DRAFT_NOT_SENT; no send).
const invoiceSummary = z.object({
  id, invoiceNumber: text, status: text, currency: text, total: amount, paid: amount, balance: amount,
  dueDate: IsoDateSchema, issued: z.boolean(), canDraft: z.boolean(), reason: text.nullable(),
  clientName: text, recipientEmail: text.nullable(), overdue: z.boolean(),
})
export const InvoiceCandidateCreditSchema = z.object({
  id, date: IsoDateSchema, description: text, amount, currency: text, account: text, accountId: id,
  assignment: z.enum(['ASSIGNED_TO_CLIENT', 'AMBIGUOUS_UNASSIGNED']),
  exactBalanceMatch: z.boolean(), referencesInvoice: z.boolean(), possibleDuplicate: z.boolean(),
})
export const InvoiceFollowupPreviewSchema = z.object({
  invoice: invoiceSummary, candidates: InvoiceCandidateCreditSchema.array(), ambiguousCount: z.number(),
  excluded: z.object({ linked: z.number(), split: z.number(), currency: z.number(),
    personalOrOverhead: z.number(), otherProject: z.number(), unassigned: z.number(), total: z.number() }),
  truncated: z.boolean(), scope: z.object({ accountIds: id.array(), periodStart: IsoDateSchema, periodEnd: IsoDateSchema }),
})
export const OpenInvoiceSchema = z.object({
  id, invoiceNumber: text, status: text, currency: text, balance: amount, dueDate: IsoDateSchema,
  clientName: text, projectId: id.nullable(),
})
export const InvoiceFollowupListSchema = z.object({ invoices: OpenInvoiceSchema.array() })
export const ReminderDraftSchema = z.object({
  status: z.literal('DRAFT_NOT_SENT'), invoice: invoiceSummary, candidateCredits: InvoiceCandidateCreditSchema.array(),
  recipientEmail: text.nullable(), recipientName: text, subject: text, body: text,
})
// Stage C C4: spending & FX wire contract (read-only; explicit FX only).
// Amounts are lossless strings (amount regex). converted is null when no
// target is chosen; fields are null (never 1:1) when a rate is missing.
const convertedTotals = z.object({
  spendingInflow: amount.nullable(), spendingOutflow: amount.nullable(),
  transferInflow: amount.nullable(), transferOutflow: amount.nullable(),
  cardSettlementInflow: amount.nullable(), cardSettlementOutflow: amount.nullable(),
  loanPrincipalInflow: amount.nullable(), loanPrincipalOutflow: amount.nullable(),
  loanInterestOutflow: amount.nullable(),
})
export const SpendingTotalSchema = z.object({
  currency: text, transactionCount: z.number(), truncated: z.boolean(),
  grossInflow: amount, grossOutflow: amount,
  spendingInflow: amount, spendingOutflow: amount,
  transferInflow: amount, transferOutflow: amount,
  cardSettlementInflow: amount, cardSettlementOutflow: amount,
  loanPrincipalInflow: amount, loanPrincipalOutflow: amount,
  loanProceedsInflow: amount, loanProceedsOutflow: amount,
  loanInterestOutflow: amount,
  otherNonSpendingInflow: amount, otherNonSpendingOutflow: amount,
  otherNonSpendingLines: z.number(),
  personalNet: amount, overheadNet: amount,
  undecidedLines: z.number(), undecidedInflow: amount, undecidedOutflow: amount,
  fx: z.object({
    rate: z.number(), rateSource: z.literal('ECB/Frankfurter'), rateMonth: text,
  }).nullable(),
  converted: convertedTotals.nullable(),
  missingFx: z.boolean(),
})
export const SpendingSummarySchema = z.object({
  truncated: z.boolean(),
  targetCurrency: text.nullable(),
  rateMonth: text.nullable(),
  rateSource: z.literal('ECB/Frankfurter').nullable(),
  totals: SpendingTotalSchema.array(),
  missingCurrencies: text.array(),
})
const row = z.object({ id, date: IsoDateSchema, description: text, amount, account: text, currency: text,
  personalLines: z.number(), assignment: text, projectId: id.nullable(), category: text.nullable(),
  legacy: z.boolean(), split: z.boolean(), linked: z.boolean(), locked: z.boolean(), version: RowVersionSchema })
const item = PatchReviewItemBodySchema.extend({
  rows: row.array(), reason: text, rowCount: z.number(), totalAmount: amount, currency: text,
  candidate: z.object({ status: text, transactionId: id, options: unit.extend({
    conflicts: text.array(), eligibleForDeposit: z.boolean(), charges: charge.extend({
      exactRentMatch: z.boolean(), eligibleForRent: z.boolean(), conflicts: text.array(),
    }).array(),
  }).array() }).optional(),
}).strip()
/**
 * Increment 2 F4: optional read-only automatic bank check attached to a
 * single-account Monthly Review detail (owner UI only). Mirrors
 * `ScopedStatementChecks` in `@/lib/source-statements/check`; absent entirely
 * when `SOURCE_STATEMENT_CHECK_ENABLED` is off, so flag-off payloads parse
 * unchanged. MCP strips this field (see `review-tools.ts`) — source-only
 * memo text never leaves the authenticated owner UI.
 */
const statementFactSchema = z.object({
  date: IsoDateSchema, amount: text, ordinal: z.number().int().nonnegative(), description: text,
})
export const ScopedStatementChecksSchema = z.object({
  asOf: text,
  checks: z.array(z.union([
    z.object({
      status: z.enum(['pass', 'difference', 'internal_mismatch', 'unavailable']),
      batchId: id, accountId: id, asOf: text, currency: text,
      currencyBasis: z.enum(['ACCOUNT', 'DECLARED']),
      basis: z.enum(['DECLARED_PERIOD', 'OBSERVED_SPAN', 'UNKNOWN']),
      from: IsoDateSchema.nullable(), to: IsoDateSchema.nullable(), limit: text.nullable(),
      matched: z.number().int().nonnegative(), netDifference: text.nullable(),
      missing: statementFactSchema.extend({ possibleRepairId: id.optional() }).array(),
      changed: z.object({
        statement: statementFactSchema,
        ledger: z.object({ id, date: IsoDateSchema, amount: text }),
      }).array(),
      extra: z.object({ id, date: IsoDateSchema, amount: text }).array(),
      groups: z.object({
        date: IsoDateSchema, amount: text,
        side: z.enum(['statement', 'ledger']), count: z.number().int().nonnegative(),
      }).array(),
      discrepancies: z.object({
        field: z.enum(['closing', 'credits', 'debits']), declared: text, calculated: text,
      }).array(),
      deliveryCount: z.number().int().positive(),
    }),
    z.object({
      status: z.literal('failed'), batchId: id, asOf: text,
      deliveryCount: z.literal(1),
    }),
  ])),
})
export const ReviewDetailSchema = CreateReviewBodySchema.extend({
  id, status, businessType: z.enum(['personal', 'freelance', 'property']), preparedVersion: id, canComplete: z.boolean(),
  gapCount: z.number(), statementMismatchCount: z.number().int().optional(), openItems: z.number(), deferred: z.number(),
  dismissed: z.number().optional(), lastReviewedAt: text.nullable().optional(), changedSinceReview: z.boolean().optional(),
  categories: named.array(), receipts: ReceiptSchema.array(),
  importBatchIds: id.array(), features: z.object({ broadBatch: z.boolean(), freelancer: z.boolean().optional(), spendingFx: z.boolean().optional(), rules: z.boolean().optional() }),
  // Assignment offers require the project. Older category-only offers omit this flag.
  ruleOffers: z.object({ receiptId: id, keyword: text, summary: text,
    projectName: text.nullable().optional(), requiresProject: z.boolean().optional() }).array().optional(),
  // Assignable destinations; emitted for property and freelance users only.
  projectChoices: z.object({ projectId: id, name: text, role: text }).array().optional(),
  queue: z.object({ groups: item.array(), exceptions: item.array(), personal: row.array(), alreadyCategorized: row.array(),
    undecided: item.array(), total: z.number(), truncated: z.boolean(), warning: text.nullable() }),
  coverage: z.object({ accountId: id, accountName: text, currency: text, rowCountInPeriod: z.number(),
    earliestTxDateInPeriod: text.nullable(), latestTxDateInPeriod: text.nullable(), latestTxDateOverall: text.nullable(),
    lastImportAt: text.nullable(), hasZeroRowsInPeriod: z.boolean(), hasTrailingGap: z.boolean(), reconciliationNote: text,
    // Stage C C2 (HA-F8 full): 4-tier statement-interval coverage. Optional so
    // Stage B fixtures and flag-off payloads parse unchanged.
    // Owner-confirmed dropped from v1 per owner decision 2026-12-17.
    statementIntervalTier: z.enum(['observed', 'source-declared', 'reconciled', 'mismatched']).optional(),
    statementInterval: z.object({ tier: z.enum(['observed', 'source-declared', 'reconciled', 'mismatched']),
      periodStart: text, periodEnd: text, source: z.enum(['header', 'statement-period']) }).nullable().optional(),
    statementIntervalUnknown: z.boolean().optional(),
    ...coverageEvidenceFields,
    evidence: z.enum(['full', 'unverified', 'mismatched']).optional() }).array(),
  totals: z.object({ currency: text, transactionCount: z.number(), truncated: z.boolean(), inflow: amount, outflow: amount,
    net: amount, assignedInflow: amount, assignedOutflow: amount, personalNet: amount, overheadNet: amount, undecidedLines: z.number(),
    undecidedInflow: amount, undecidedOutflow: amount }).array(),
  // F4 read-only automatic bank check (flag-gated): absent when the feature
  // is off; a formal coverage tier never depends on this field.
  sourceChecks: ScopedStatementChecksSchema.optional(),
}).strip()
export type ReviewDetail = z.infer<typeof ReviewDetailSchema>
export type ReviewItem = z.infer<typeof item>
export type ReviewRow = z.infer<typeof row>
export type ReceiptData = z.infer<typeof ReceiptSchema>
export type AssignmentPreview = z.infer<typeof AssignmentPreviewSchema>
export type AssignmentBatchChoices = z.infer<typeof AssignmentBatchChoicesSchema>
export type AssignmentBatchPreview = z.infer<typeof AssignmentBatchPreviewSchema>
export type CategoryPreview = z.infer<typeof CategoryPreviewSchema>
export type RentPreview = z.infer<typeof RentPreviewSchema>
export type CorrectionPreview = z.infer<typeof CorrectionPreviewSchema>
export type InvoiceFollowupPreview = z.infer<typeof InvoiceFollowupPreviewSchema>
export type InvoiceFollowupList = z.infer<typeof InvoiceFollowupListSchema>
export type ReminderDraft = z.infer<typeof ReminderDraftSchema>
export type OpenInvoice = z.infer<typeof OpenInvoiceSchema>
export type SpendingPreviewInput = z.infer<typeof SpendingPreviewBodySchema>
export type SpendingSummary = z.infer<typeof SpendingSummarySchema>
export type SpendingTotal = z.infer<typeof SpendingTotalSchema>
