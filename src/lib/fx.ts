/**
 * FX rate utilities for dashboard currency conversion.
 *
 * All rates are stored EUR-based (ECB convention).
 * Cross-rates for USD↔GBP are derived: USD/GBP = (EUR/GBP) / (EUR/USD).
 *
 * If the requested month has no official rate yet, we carry forward the most
 * recent available rate. If no rate exists at all for a currency, we return
 * null — callers must show the original currency or omit the conversion
 * rather than silently treating the rate as 1:1.
 */

import { prisma } from '@/lib/prisma'

export type DashboardCurrency = 'USD' | 'EUR' | 'GBP'

export class MissingFxRateError extends Error {
  readonly code = 'MISSING_FX_RATE'
  constructor(
    public readonly from: string,
    public readonly to: string,
    public readonly month: string,
  ) {
    super(`Missing FX rate from ${from} to ${to} for ${month}`)
    this.name = 'MissingFxRateError'
  }
}

/**
 * In-process cache keyed by `"FROM:TO:YYYY-MM"`.
 * Expire across Fly machines even when another instance handles refresh.
 */
const rateCache = new Map<string, number>()
const missingRateCache = new Set<string>()
let expiresAt = 0

/** Invalidate all cached rates (called after fxRate refresh/upsert). */
export function clearFxRateCache(): void {
  rateCache.clear()
  missingRateCache.clear()
  expiresAt = Date.now() + 5 * 60_000
}

/**
 * Returns the conversion rate from `from` to `to` for the given month, or
 * null when no rate is available for the requested currency pair.
 * Falls back to the most recent available rate if the month is not in the DB.
 *
 * @param from   Source currency code (e.g. 'USD')
 * @param to     Target currency code (e.g. 'EUR')
 * @param month  'YYYY-MM' string for the transaction month
 * @param reader Prisma client/transaction used for `fxRate` reads. Defaults
 *               to the app client; domain callers pass their own `db`/`Tx`
 *               so the same logic (and tests) run against any database.
 */
export async function getRate(
  from: DashboardCurrency | string,
  to: DashboardCurrency | string,
  month: string,
  reader: Pick<typeof prisma, 'fxRate'> = prisma,
): Promise<number | null> {
  if (from === to) return 1
  if (Date.now() >= expiresAt) clearFxRateCache()

  const cacheKey = `${from}:${to}:${month}`
  const cached = rateCache.get(cacheKey)
  if (cached !== undefined) return cached
  if (missingRateCache.has(cacheKey)) return null

  // Normalise: we only store EUR-base rows.
  // To convert X → Y we need EUR/X and EUR/Y rates.
  const eurToFrom = from === 'EUR' ? 1 : await lookupEurRate(from, month, reader)
  const eurToTo = to === 'EUR' ? 1 : await lookupEurRate(to, month, reader)
  if (eurToFrom == null || eurToTo == null || eurToFrom === 0) {
    missingRateCache.add(cacheKey)
    return null
  }

  // rate = (EUR→To) / (EUR→From)  i.e. how many To per 1 From
  const rate = eurToTo / eurToFrom

  rateCache.set(cacheKey, rate)
  return rate
}

/**
 * Look up the EUR → quote rate for a given month.
 * Queries the DB; if the month is missing, carries forward the latest.
 * Returns null when the currency has no stored rate at all.
 */
async function lookupEurRate(quote: string, month: string, reader: Pick<typeof prisma, 'fxRate'>): Promise<number | null> {
  // Try exact month first
  const exact = await reader.fxRate.findUnique({
    where: { month_base_quote: { month, base: 'EUR', quote } },
    select: { rate: true },
  })
  if (exact) return Number(exact.rate)

  // Carry-forward: find the most recent row before this month
  const latest = await reader.fxRate.findFirst({
    where: { base: 'EUR', quote, month: { lte: month } },
    orderBy: { month: 'desc' },
    select: { rate: true },
  })
  if (latest) return Number(latest.rate)

  // Fallback: find any row (in case we're before all seeded data)
  const any = await reader.fxRate.findFirst({
    where: { base: 'EUR', quote },
    orderBy: { month: 'asc' },
    select: { rate: true },
  })
  if (any) return Number(any.rate)

  // No stored rate for this currency — never invent a 1:1 or hardcoded rate.
  return null
}

/**
 * Batch-convert an array of amounts in one DB round-trip per distinct
 * (sourceCurrency, month) pair. Much more efficient than calling getRate()
 * per row when processing large transaction sets.
 *
 * @param rows        Array of { amount, currency, month } objects
 * @param targetCurrency  The display currency to convert everything into
 * @returns           Converted amounts in the same order as `rows`; `null`
 *                    marks a row whose currency has no available FX rate.
 */
export async function convertAmounts(
  rows: { amount: number; currency: string; month: string }[],
  targetCurrency: DashboardCurrency | string,
): Promise<(number | null)[]> {
  if (rows.length === 0) return []

  // Collect distinct (currency, month) pairs that need rates
  const pairs = new Set<string>()
  for (const r of rows) {
    if (r.currency !== targetCurrency) {
      pairs.add(`${r.currency}:${r.month}`)
    }
  }

  // Prefetch all needed rates in parallel
  await Promise.all(
    [...pairs].map(async (key) => {
      const [currency, month] = key.split(':')
      await getRate(currency, targetCurrency, month)
    }),
  )

  // All available rates are now cached; missing rates resolve to null.
  const result: (number | null)[] = []
  for (const r of rows) {
    if (r.currency === targetCurrency) {
      result.push(r.amount)
      continue
    }
    const rate = await getRate(r.currency, targetCurrency, r.month)
    result.push(rate == null ? null : r.amount * rate)
  }
  return result
}
