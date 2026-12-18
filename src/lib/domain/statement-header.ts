import { z } from 'zod'
import { money, fmtMoney } from '@/lib/money'
import type { StatementHeaderDraft } from '@/lib/csv-processor'
import { invalid } from './errors'
import { statementIntervalCoverageEnabled } from './review-pilot'
import type { Tx } from './scope'

/**
 * Stage C C2 (HA-F8 full) — statement-header persistence.
 *
 * Production path: `/api/transactions/import` persists an
 * `ImportStatementHeader` per `ImportBatch` from the preview's
 * `StatementHeaderDraft` (see `processCSV` → `findStatementPeriod` /
 * `findStatementTotals`). A draft declares a period only from explicit
 * "Beginning/Ending balance as of" labels; an all-null draft (nothing
 * declared) persists nothing — absent headers mean unknown interval
 * coverage, never inferred from transaction dates.
 *
 * Persistence is gated by `STATEMENT_INTERVAL_COVERAGE_ENABLED`: with the
 * flag off this helper is a no-op (returns null, zero writes), so flag-off
 * imports stay byte-identical to Stage B. Currency is always taken from the
 * owned account server-side; `source` is mapped from the import profile
 * (`'excel'` → `'xlsx'`). Malformed drafts fail closed (400).
 */

export type StatementHeaderSource = 'csv' | 'xlsx' | 'pdf'

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const MAX_ABS_AMOUNT = 10_000_000_000 // matches the import route Decimal(12,2) guard

const StatementHeaderInputSchema = z.object({
  periodStart: z.string().regex(ISO_DATE).nullable().optional(),
  periodEnd: z.string().regex(ISO_DATE).nullable().optional(),
  declaredOpeningBalance: z.number().finite().nullable().optional(),
  declaredClosingBalance: z.number().finite().nullable().optional(),
  declaredTotals: z.object({
    credits: z.number().finite(),
    debits: z.number().finite(),
  }).nullable().optional(),
})

export type StatementHeaderInput = z.infer<typeof StatementHeaderInputSchema>

/**
 * Normalize a client/producer draft into persistable amounts. Pure and
 * unit-tested; never invents a period — a draft without a complete period
 * (both dates, in order) persists balance/totals evidence only, and a draft
 * with nothing declared returns null (nothing to persist).
 */
export function draftToHeaderData(draft: StatementHeaderInput | StatementHeaderDraft | null | undefined) {
  if (!draft) return null
  const periodStart = draft.periodStart ?? null
  const periodEnd = draft.periodEnd ?? null
  const opening = draft.declaredOpeningBalance ?? null
  const closing = draft.declaredClosingBalance ?? null
  const totals = draft.declaredTotals ?? null
  if (periodStart != null && !ISO_DATE.test(periodStart)) throw invalid('Statement header periodStart must be YYYY-MM-DD.')
  if (periodEnd != null && !ISO_DATE.test(periodEnd)) throw invalid('Statement header periodEnd must be YYYY-MM-DD.')
  if (periodStart != null && periodEnd != null && periodEnd < periodStart) {
    throw invalid('Statement header periodEnd must not be before periodStart.')
  }
  for (const [name, value] of [['declaredOpeningBalance', opening], ['declaredClosingBalance', closing]] as const) {
    if (value != null && (!Number.isFinite(value) || Math.abs(value) >= MAX_ABS_AMOUNT)) {
      throw invalid(`Statement header ${name} is out of range.`)
    }
  }
  if (totals != null && (!Number.isFinite(totals.credits) || !Number.isFinite(totals.debits) ||
    Math.abs(totals.credits) >= MAX_ABS_AMOUNT || Math.abs(totals.debits) >= MAX_ABS_AMOUNT)) {
    throw invalid('Statement header declaredTotals are out of range.')
  }
  if (periodStart == null || periodEnd == null) {
    // No complete declared interval: totals/balances alone cannot support the
    // source-declared tier. Persist nothing rather than a dateless hint.
    return null
  }
  return {
    periodStart: new Date(periodStart),
    periodEnd: new Date(periodEnd),
    declaredOpeningBalance: opening != null ? fmtMoney(money(opening)) : undefined,
    declaredClosingBalance: closing != null ? fmtMoney(money(closing)) : undefined,
    declaredTotals: totals != null ? { credits: Number(fmtMoney(money(totals.credits))), debits: Number(fmtMoney(money(totals.debits))) } : undefined,
  }
}

/**
 * Persist (upsert by importBatchId) the statement header for one import
 * batch. Flag-off or nothing-declared → null with zero writes. Caller must
 * run inside the import transaction so header + rows commit atomically.
 * Returns the persisted row, or null when there was nothing to store.
 */
export async function persistStatementHeader(
  tx: Tx,
  input: { importBatchId: string; accountId: string; currency: string; source: StatementHeaderSource; draft: StatementHeaderInput | StatementHeaderDraft | null },
) {
  if (!statementIntervalCoverageEnabled()) return null
  const data = draftToHeaderData(input.draft)
  if (!data) return null
  const row = { ...data, currency: input.currency, source: input.source }
  return tx.importStatementHeader.upsert({
    where: { importBatchId: input.importBatchId },
    create: { importBatchId: input.importBatchId, accountId: input.accountId, ...row },
    update: row,
  })
}

/** Map the import profile source to the stored header source ('excel' → 'xlsx'). */
export function headerSourceFromProfile(source: string | undefined): StatementHeaderSource {
  if (source === 'pdf') return 'pdf'
  if (source === 'excel' || source === 'xlsx') return 'xlsx'
  return 'csv'
}

export { StatementHeaderInputSchema }
