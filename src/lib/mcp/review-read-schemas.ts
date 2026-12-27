/**
 * Monthly Review read contracts (SDD composable-finance-mcp, CAP-4–CAP-7).
 *
 * Pure Zod v4 schemas for the scoped `list_reviews` branch and the three new
 * independent reads (`get_review_status`, `list_review_items`,
 * `get_review_item`). Handlers live elsewhere and must project exactly these
 * fields: every object here is strict, dates are ISO calendar days,
 * timestamps are ISO strings, and amounts are signed fixed-two-decimal
 * strings per currency. No session state — each call re-evaluates against a
 * fresh snapshot and carries only opaque cursors and version tokens.
 */
import { z } from 'zod/v4'
import { coverageEvidenceFields } from './coverage-evidence'

// SDD §3 notation: IDs, item keys and versions share the domain constraint
// (nonempty, max 200 chars — see `src/lib/domain/review-schemas.ts`).
const idInput = z.string().trim().min(1).max(200)
const idOutput = z.string().min(1).max(200)
const cursor = z.string().min(1).max(2048)
const isoDay = z.iso.date()
const isoTimestamp = z.iso.datetime()
const moneyAmount = z.string().regex(/^-?\d+\.\d{2}$/)
const nonnegativeInt = z.number().int().nonnegative()
const currency = z.string().min(1)

const reviewStatus = z.enum(['IN_PROGRESS', 'COMPLETED', 'COMPLETED_WITH_OPEN_ITEMS'])
const disposition = z.enum(['OPEN', 'DEFERRED', 'DISMISSED'])
// Type rank order (SDD CAP-6): also the queue comparator's rank order.
const itemType = z.enum([
  'OVERLAP_AMBIGUOUS', 'RENT_CREDIT_EXCEPTION', 'CATEGORY_GROUP', 'OUTLIER_TX', 'UNDECIDED_ASSIGNMENT',
])

function inclusiveDays(periodStart: string, periodEnd: string) {
  return Math.round((Date.parse(periodEnd) - Date.parse(periodStart)) / 86_400_000) + 1
}

// ── CAP-4 · scoped list_reviews input ──────────────────────────────────────
// `{}` is the legacy path and must not gain scoped defaults; the default
// limit applies only once the scoped branch (both dates) is chosen. Paging
// without dates, a single date, a reversed range and ranges over 366 days
// are all rejected. MCP clients need the properties on an object root.
export const scopedListReviewsSchema = z.strictObject({
  periodStart: isoDay.optional(),
  periodEnd: isoDay.optional(),
  cursor: cursor.optional(),
  limit: z.number().int().min(1).max(50).optional(),
}).superRefine((input, ctx) => {
  if (!Object.keys(input).length) return
  if (!input.periodStart || !input.periodEnd) {
    ctx.addIssue({ code: 'custom', message: 'Provide periodStart and periodEnd together.' })
  } else if (input.periodEnd < input.periodStart) {
    ctx.addIssue({ code: 'custom', path: ['periodEnd'], message: 'periodEnd must be on or after periodStart.' })
  } else if (inclusiveDays(input.periodStart, input.periodEnd) > 366) {
    ctx.addIssue({ code: 'custom', path: ['periodEnd'], message: 'The date range must be at most 366 days.' })
  } else input.limit ??= 20
})

// ── CAP-5/6/7 · new read inputs ─────────────────────────────────────────────
export const getReviewStatusSchema = z.strictObject({
  reviewId: idInput,
})

export const listReviewItemsSchema = z.strictObject({
  reviewId: idInput,
  disposition: disposition.default('OPEN'),
  cursor: cursor.optional(),
  limit: z.number().int().min(1).max(50).default(20),
})

export const getReviewItemSchema = z.strictObject({
  reviewId: idInput,
  itemType,
  itemKey: idInput,
  itemVersion: idInput,
  cursor: cursor.optional(),
  limit: z.number().int().min(1).max(100).default(25),
})

// ── Shared output pieces ────────────────────────────────────────────────────
// Exported for the M3 prepare schemas, which reuse these shapes verbatim.
export const viewShape = {
  reviewId: idOutput,
  preparedVersion: idOutput,
  readVersion: idOutput,
  evaluatedAt: isoTimestamp,
  truncated: z.boolean(),
  warning: z.string().nullable(),
}

export const handoff = z.strictObject({
  available: z.boolean(),
  reviewPath: z.string().min(1).optional(),
  appUrl: z.string().min(1).optional(),
  reason: z.string().optional(),
})

export const decisionCounts = z.strictObject({
  open: nonnegativeInt,
  deferred: nonnegativeInt,
  dismissed: nonnegativeInt,
  unresolved: nonnegativeInt,
})

const decisionRefShape = {
  itemType,
  itemKey: idOutput,
  itemVersion: idOutput,
}

export const decision = z.strictObject({
  ...decisionRefShape,
  label: z.string(),
  reason: z.string(),
  disposition,
  entryCount: nonnegativeInt,
  totalAmount: moneyAmount,
  currency,
  handoff,
})

// ── CAP-4 · scoped list_reviews output ─────────────────────────────────────
// One object root serving both branches: the legacy `{}` payload (the exact
// `listReviewsOutputSchema` shape from `output-schemas.ts`, mirrored here so
// this module stays dependency-free) and the scoped payload, which adds
// account/review enrichment plus `discovery`. The branch is all-or-none:
// scoped additions appear on every account and review exactly when a
// `discovery` block is present, and never otherwise.
const legacyAccount = z.strictObject({
  id: idOutput, name: z.string(), currency,
})
const scopedAccount = z.strictObject({
  id: idOutput, name: z.string(), currency,
  label: z.string(), archived: z.boolean(), rowCount: nonnegativeInt,
  previous: z.boolean(), suggested: z.boolean(),
})

const legacyReview = z.strictObject({
  id: idOutput, periodStart: z.string(), periodEnd: z.string(), periodLabel: z.string(),
  accountIds: z.array(z.string()), status: reviewStatus,
  completedAt: z.string().nullable(), lastReviewedAt: z.string().nullable(), updatedAt: z.string(),
})
const scopedReview = z.strictObject({
  id: idOutput, periodStart: z.string(), periodEnd: z.string(), periodLabel: z.string(),
  accountIds: z.array(z.string()), status: reviewStatus,
  completedAt: z.string().nullable(), lastReviewedAt: z.string().nullable(), updatedAt: z.string(),
  overlap: z.enum(['exact', 'partial']),
  storedStatus: reviewStatus,
  statusSource: z.literal('stored'),
  handoff,
})

const suggestedScope = z.strictObject({
  periodStart: z.string(), periodEnd: z.string(), periodLabel: z.string(), accountIds: z.array(z.string()),
})

const discovery = z.strictObject({
  evaluatedAt: isoTimestamp,
  matchCount: nonnegativeInt,
  nextCursor: cursor.nullable(),
  startHandoff: handoff,
})

const isScopedAccount = (account: z.infer<typeof scopedAccount> | z.infer<typeof legacyAccount>) =>
  'label' in account
const isScopedReview = (review: z.infer<typeof scopedReview> | z.infer<typeof legacyReview>) =>
  'overlap' in review

export const scopedListReviewsOutputSchema = z.strictObject({
  accounts: z.array(z.union([scopedAccount, legacyAccount])),
  reviews: z.array(z.union([scopedReview, legacyReview])),
  suggested: suggestedScope,
  statusNote: z.string(),
  discovery: discovery.optional(),
}).superRefine((output, ctx) => {
  const scoped = output.discovery !== undefined
  output.accounts.forEach((account, index) => {
    if (isScopedAccount(account) !== scoped) {
      ctx.addIssue({
        code: 'custom', path: ['accounts', index],
        message: scoped
          ? 'Scoped accounts must include label, archived, rowCount, previous and suggested.'
          : 'Legacy accounts must not include scoped fields.',
      })
    }
  })
  output.reviews.forEach((review, index) => {
    if (isScopedReview(review) !== scoped) {
      ctx.addIssue({
        code: 'custom', path: ['reviews', index],
        message: scoped
          ? 'Scoped reviews must include overlap, storedStatus, statusSource and handoff.'
          : 'Legacy reviews must not include scoped fields.',
      })
    }
  })
})

// ── CAP-5 · get_review_status output ────────────────────────────────────────
const statusCoverageRow = z.strictObject({
  ...coverageEvidenceFields,
  accountId: idOutput,
  evidence: z.enum(['full', 'unverified', 'mismatched']),
  statementIntervalTier: z.enum(['observed', 'source-declared', 'reconciled', 'mismatched']).optional(),
  statementIntervalUnknown: z.boolean().optional(),
  rowCountInPeriod: nonnegativeInt,
  earliestTxDateInPeriod: isoDay.nullable(),
  latestTxDateInPeriod: isoDay.nullable(),
})

const statusTotalRow = z.strictObject({
  currency,
  transactionCount: nonnegativeInt,
  inflow: moneyAmount,
  outflow: moneyAmount,
  net: moneyAmount,
})

const nextAction = z.strictObject({
  kind: z.enum([
    'NARROW_SCOPE', 'COVERAGE_UNAVAILABLE', 'RESOLVE_STATEMENT_MISMATCH', 'ADD_EVIDENCE',
    'OPEN_DECISION', 'FINISH_IN_APP', 'FINISH_WITH_OPEN_ITEMS', 'REVIEW_REMAINING', 'DONE',
  ]),
  message: z.string(),
})

const nextDecision = z.strictObject({
  ...decisionRefShape,
  label: z.string(),
  disposition,
  handoff,
})

export const getReviewStatusOutputSchema = z.strictObject({
  ...viewShape,
  periodStart: isoDay,
  periodEnd: isoDay,
  periodLabel: z.string(),
  accounts: z.array(z.strictObject({
    id: idOutput, label: z.string(), currency, archived: z.boolean(),
  })),
  storedStatus: reviewStatus,
  liveStatus: reviewStatus,
  lastReviewedAt: isoTimestamp.nullable(),
  changedSinceReview: z.boolean(),
  decisionCounts,
  queueTotal: nonnegativeInt,
  coverage: z.array(statusCoverageRow),
  coverageNote: z.string(),
  gapCount: nonnegativeInt,
  mismatchCount: nonnegativeInt,
  totals: z.array(statusTotalRow),
  canComplete: z.boolean(),
  nextAction,
  nextDecision: nextDecision.nullable(),
  handoff,
})

// ── CAP-6 · list_review_items output ────────────────────────────────────────
export const listReviewItemsOutputSchema = z.strictObject({
  ...viewShape,
  disposition,
  decisionCounts,
  items: z.array(decision),
  nextCursor: cursor.nullable(),
})

// ── CAP-7 · get_review_item output ──────────────────────────────────────────
const reviewRow = z.strictObject({
  id: idOutput,
  date: isoDay,
  description: z.string(),
  amount: moneyAmount,
  currency,
  accountId: idOutput,
  accountLabel: z.string(),
  category: z.string().nullable(),
  assignment: z.string(),
  locked: z.boolean(),
  split: z.boolean(),
  linked: z.boolean(),
  version: z.strictObject({
    updatedAt: isoTimestamp,
    splitRevision: nonnegativeInt,
  }),
})

export const getReviewItemOutputSchema = z.strictObject({
  ...viewShape,
  item: decision,
  rows: z.array(reviewRow),
  nextCursor: cursor.nullable(),
})
