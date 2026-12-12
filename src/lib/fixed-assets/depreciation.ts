/**
 * Recommended MACRS depreciation — pure engine (integer cents, BigInt ratios).
 *
 * Straight-line schedules are built from convention-weighted equivalent
 * months; declining-balance schedules use the published half-year tables
 * where available (`./macrs-tables`) and otherwise an exact rational
 * calendar-year DB-then-switch-to-SL calculation (DB rate on the
 * beginning-of-year remaining basis, scaled by the convention fraction).
 * Annual amounts come from rounded
 * cumulative targets, so years sum to the depreciable basis exactly and
 * cumulative depreciation can never exceed
 * `costBasis − §179 − bonus` (see `computeDepreciableBasis`).
 *
 * Bonus and §179 are explicit caller-supplied elections only — this engine
 * never elects them itself. LAND never depreciates. Amounts here are a
 * *recommended* schedule for the preparer's Form 4562, not a posting.
 */

import { assertCents, type Cents } from '@/lib/tax-close/types'
import {
  FIXED_ASSET_CLASSES,
  FIXED_ASSET_CLASS_DEFAULTS,
  MACRS_PERCENT_SCALE,
  REAL_PROPERTY_CLASSES,
  macrsHalfYearTableBps,
  type DepreciationConvention,
  type DepreciationMethod,
  type FixedAssetClass,
} from './macrs-tables'

export const DEPRECIATION_DISCLAIMER = 'Recommended schedule — preparer’s Form 4562 governs.'

export class FixedAssetError extends Error {
  readonly status = 400
}

export type DepreciationInput = {
  assetClass: FixedAssetClass
  /** YYYY-MM-DD. */
  placedInServiceDate: string
  /** Positive magnitude integer cents. */
  costBasisCents: Cents
  /** Explicit preparer §179 election, positive magnitude cents. Default 0. */
  section179Cents?: Cents
  /** Explicit preparer bonus percentage, integer 0–100, applied after §179. Default 0. */
  bonusPct?: number
  method?: DepreciationMethod
  convention?: DepreciationConvention
  /** Overrides the class default; required for OTHER, must be null for LAND/NONE. */
  recoveryMonths?: number | null
  /**
   * Depreciation already taken on the depreciable basis (excluding §179/bonus),
   * consumed FIFO from the earliest scheduled years and never re-posted.
   */
  priorAccumulatedDepreciationCents?: Cents
  /** YYYY-MM-DD disposal date; truncates and prorates the disposal year. */
  disposedDate?: string | null
}

export type AnnualDepreciationRow = {
  year: number
  /** Positive magnitude cents. */
  amountCents: Cents
}

export type RecommendedDepreciationSchedule = {
  assetClass: FixedAssetClass
  method: DepreciationMethod
  convention: DepreciationConvention
  recoveryMonths: number | null
  costBasisCents: Cents
  section179Cents: Cents
  bonusCents: Cents
  /** costBasis − §179 − bonus; cumulative scheduled depreciation never exceeds this. */
  depreciableBasisCents: Cents
  priorCarryoverCents: Cents
  /** Calendar-year rows remaining after prior carryover is consumed FIFO. */
  rows: AnnualDepreciationRow[]
  totalScheduledCents: Cents
  disclaimer: string
}

export type MonthlyDepreciationRow = {
  /** 'YYYY-MM' */
  month: string
  amountCents: Cents
}

// --- exact rational helpers (BigInt; repo target ES2018 bans `1n` literals) ---

type Fraction = { num: bigint; den: bigint }

function bigintGcd(a: bigint, b: bigint): bigint {
  let x = a < BigInt(0) ? -a : a
  let y = b < BigInt(0) ? -b : b
  while (y !== BigInt(0)) {
    const remainder = x % y
    x = y
    y = remainder
  }
  return x
}

/**
 * Reduced fraction constructor. Reduction matters: without it denominators
 * square every calendar year in the DB simulation and a long recovery
 * period (e.g. a custom 39-yr DB asset) becomes astronomically large.
 */
const frac = (num: bigint, den: bigint): Fraction => {
  if (num === BigInt(0)) return { num: BigInt(0), den: BigInt(1) }
  const divisor = bigintGcd(num, den)
  return divisor > BigInt(1)
    ? { num: num / divisor, den: den / divisor }
    : { num, den }
}
const fracMul = (a: Fraction, b: Fraction): Fraction => frac(a.num * b.num, a.den * b.den)
const fracAdd = (a: Fraction, b: Fraction): Fraction =>
  frac(a.num * b.den + b.num * a.den, a.den * b.den)
const fracSubNonNeg = (a: Fraction, b: Fraction): Fraction =>
  frac(a.num * b.den - b.num * a.den, a.den * b.den)
const fracGte = (a: Fraction, b: Fraction): boolean => a.num * b.den >= b.num * a.den
const fracOneMinus = (a: Fraction): Fraction => frac(a.den - a.num, a.den)

/** roundHalfUp(num / den) for num >= 0, den > 0. */
function divRoundHalfUp(num: bigint, den: bigint): bigint {
  const quotient = num / den
  const remainder = num % den
  return remainder * BigInt(2) >= den ? quotient + BigInt(1) : quotient
}

/** roundHalfUp(amountCents × frac) as integer cents. */
function centsTimesFraction(amountCents: Cents, ratio: Fraction): Cents {
  return Number(divRoundHalfUp(BigInt(amountCents) * ratio.num, ratio.den))
}

// --- calendar helpers ---

type CalendarDay = { year: number; month: number; day: number }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function parseCalendarDay(value: string, label: string): CalendarDay {
  if (!DATE_RE.test(value)) throw new FixedAssetError(`${label} must be YYYY-MM-DD, got ${value}`)
  const ms = Date.parse(`${value}T00:00:00Z`)
  if (!Number.isFinite(ms)) throw new FixedAssetError(`${label} is not a valid date: ${value}`)
  const parsed = new Date(ms)
  const year = parsed.getUTCFullYear()
  const month = parsed.getUTCMonth() + 1
  const day = parsed.getUTCDate()
  // Reject rollovers such as 2025-02-30.
  if (`${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` !== value) {
    throw new FixedAssetError(`${label} is not a valid date: ${value}`)
  }
  return { year, month, day }
}

function quarterOfMonth(month: number): number {
  return Math.floor((month - 1) / 3) + 1
}

/** Equivalent half-months credited in the placed-in-service year. */
function firstYearEquivHalfMonths(convention: DepreciationConvention, placedMonth: number): number {
  switch (convention) {
    case 'MID_MONTH':
      return 2 * (12 - placedMonth) + 1
    case 'HALF_YEAR':
      return 12
    case 'MID_QUARTER': {
      const quarter = quarterOfMonth(placedMonth)
      return 24 - (quarter - 1) * 6 - 3 // Q1 21, Q2 15, Q3 9, Q4 3
    }
    case 'NONE':
      return 24
  }
}

/** Fraction of the placed-in-service recovery year falling in calendar year 1. */
function firstYearFraction(convention: DepreciationConvention, placedMonth: number): Fraction {
  switch (convention) {
    case 'MID_MONTH':
      return frac(BigInt(firstYearEquivHalfMonths(convention, placedMonth)), BigInt(24))
    case 'HALF_YEAR':
      return frac(BigInt(1), BigInt(2))
    case 'MID_QUARTER': {
      const quarter = quarterOfMonth(placedMonth)
      return frac(BigInt(9 - 2 * quarter), BigInt(8)) // 7/8, 5/8, 3/8, 1/8
    }
    case 'NONE':
      return frac(BigInt(1), BigInt(1))
  }
}

/** Fraction of a full disposal-year amount creditable under the convention. */
function disposalYearFraction(convention: DepreciationConvention, disposedMonth: number): Fraction {
  switch (convention) {
    case 'MID_MONTH':
      return frac(BigInt(2 * (disposedMonth - 1) + 1), BigInt(24))
    case 'HALF_YEAR':
      return frac(BigInt(1), BigInt(2))
    case 'MID_QUARTER': {
      const quarter = quarterOfMonth(disposedMonth)
      return frac(BigInt(2 * quarter - 1), BigInt(8)) // 1/8, 3/8, 5/8, 7/8
    }
    case 'NONE':
      return frac(BigInt(disposedMonth), BigInt(12))
  }
}

// --- basis ---

/**
 * Depreciable basis after explicit preparer elections:
 * `bonus = roundHalfUp((cost − §179) × bonusPct / 100)`.
 * Refuses §179 above cost — the engine never invents an election.
 */
export function computeDepreciableBasis(
  costBasisCents: Cents,
  section179Cents: Cents = 0,
  bonusPct = 0,
): { afterSection179Cents: Cents; bonusCents: Cents; depreciableBasisCents: Cents } {
  assertCents(costBasisCents, 'cost basis')
  assertCents(section179Cents, 'section 179')
  if (costBasisCents < 0) throw new FixedAssetError('Cost basis must not be negative.')
  if (section179Cents < 0) throw new FixedAssetError('Section 179 amount must not be negative.')
  if (!Number.isSafeInteger(bonusPct) || bonusPct < 0 || bonusPct > 100) {
    throw new FixedAssetError(`Bonus percentage must be an integer 0–100, got ${bonusPct}.`)
  }
  if (section179Cents > costBasisCents) {
    throw new FixedAssetError('Section 179 amount exceeds cost basis.')
  }
  const afterSection179Cents = costBasisCents - section179Cents
  const bonusCents = Number(
    divRoundHalfUp(BigInt(afterSection179Cents) * BigInt(bonusPct), BigInt(100)),
  )
  return {
    afterSection179Cents,
    bonusCents,
    depreciableBasisCents: afterSection179Cents - bonusCents,
  }
}

// --- config resolution ---

type ResolvedConfig = {
  method: DepreciationMethod
  convention: DepreciationConvention
  recoveryMonths: number | null
}

function resolveConfig(input: DepreciationInput): ResolvedConfig {
  if (!(FIXED_ASSET_CLASSES as readonly string[]).includes(input.assetClass)) {
    throw new FixedAssetError(`Unknown fixed asset class: ${String(input.assetClass)}`)
  }
  const defaults = FIXED_ASSET_CLASS_DEFAULTS[input.assetClass]
  const method = input.method ?? defaults.method
  const convention = input.convention ?? defaults.convention
  const recoveryMonths =
    input.recoveryMonths !== undefined ? input.recoveryMonths : defaults.recoveryMonths

  if (input.assetClass === 'LAND') {
    if (method !== 'NONE') throw new FixedAssetError('LAND is never depreciable; method must be NONE.')
    if (recoveryMonths !== null) throw new FixedAssetError('LAND has no recovery period.')
    if (convention !== 'NONE') throw new FixedAssetError('LAND has no depreciation convention.')
    return { method, convention, recoveryMonths: null }
  }
  if (method === 'NONE') {
    if (recoveryMonths !== null) throw new FixedAssetError('A non-depreciable asset has no recovery period.')
    return { method, convention, recoveryMonths: null }
  }
  if (recoveryMonths === null || recoveryMonths === undefined) {
    throw new FixedAssetError(
      `Asset class ${input.assetClass} needs an explicit recoveryMonths; no default is invented.`,
    )
  }
  if (!Number.isSafeInteger(recoveryMonths) || recoveryMonths <= 0) {
    throw new FixedAssetError(`Recovery months must be a positive integer, got ${recoveryMonths}.`)
  }
  if ((method === 'DB200' || method === 'DB150') && recoveryMonths % 12 !== 0) {
    throw new FixedAssetError('Declining-balance recovery must be a whole number of years (months divisible by 12).')
  }
  return { method, convention, recoveryMonths }
}

// --- annual schedule builders (full schedule, before disposal/prior) ---

function straightLineRows(
  basisCents: Cents,
  placed: CalendarDay,
  recoveryMonths: number,
  convention: DepreciationConvention,
): AnnualDepreciationRow[] {
  const totalHalfMonths = recoveryMonths * 2
  const equivHalfMonths: number[] = []
  let remaining = totalHalfMonths
  let take = Math.min(firstYearEquivHalfMonths(convention, placed.month), remaining)
  equivHalfMonths.push(take)
  remaining -= take
  while (remaining > 0) {
    take = Math.min(24, remaining)
    equivHalfMonths.push(take)
    remaining -= take
  }
  const rows: AnnualDepreciationRow[] = []
  let cumulativeHalf = 0
  let previousCents = 0
  equivHalfMonths.forEach((halfMonths, index) => {
    cumulativeHalf += halfMonths
    const cumulativeCents = Number(
      divRoundHalfUp(BigInt(basisCents) * BigInt(cumulativeHalf), BigInt(totalHalfMonths)),
    )
    rows.push({ year: placed.year + index, amountCents: cumulativeCents - previousCents })
    previousCents = cumulativeCents
  })
  return rows
}

function tableRows(
  basisCents: Cents,
  placed: CalendarDay,
  tableBps: readonly number[],
): AnnualDepreciationRow[] {
  const rows: AnnualDepreciationRow[] = []
  let cumulativeBps = 0
  let previousCents = 0
  tableBps.forEach((bps, index) => {
    cumulativeBps += bps
    const cumulativeCents = Number(
      divRoundHalfUp(BigInt(basisCents) * BigInt(cumulativeBps), BigInt(MACRS_PERCENT_SCALE)),
    )
    rows.push({ year: placed.year + index, amountCents: cumulativeCents - previousCents })
    previousCents = cumulativeCents
  })
  return rows
}

/**
 * Calendar-year DB proportions, as in the Pub 946 tables: each calendar year
 * applies the DB rate to the beginning-of-year remaining basis, scaled by
 * the year's convention fraction (half-year, mid-quarter, …), switching
 * permanently to straight-line over the remaining equivalent years once the
 * SL amount reaches the DB amount. (5-yr 200DB HY: 20%, 32%, 19.2%, then
 * SL 11.52% ×2 and a 5.76% stub — the published table.)
 */
function decliningBalanceCalendarProportions(
  recoveryYears: number,
  method: 'DB200' | 'DB150',
  convention: DepreciationConvention,
  placedMonth: number,
): Fraction[] {
  const rate: Fraction =
    method === 'DB200'
      ? frac(BigInt(2), BigInt(recoveryYears))
      : frac(BigInt(3), BigInt(2 * recoveryYears))
  const firstFraction = firstYearFraction(convention, placedMonth)
  const equivYears: Fraction[] = [firstFraction]
  for (let index = 1; index < recoveryYears; index++) {
    equivYears.push(frac(BigInt(1), BigInt(1)))
  }
  const stub = fracOneMinus(firstFraction)
  if (stub.num > BigInt(0)) equivYears.push(stub)

  const proportions: Fraction[] = []
  let remaining = frac(BigInt(1), BigInt(1))
  let remainingYears = frac(BigInt(recoveryYears), BigInt(1))
  let switched = false
  let straightLineFullYear: Fraction = frac(BigInt(0), BigInt(1))
  for (const equiv of equivYears) {
    const dbAmount = fracMul(fracMul(remaining, rate), equiv)
    if (!switched) {
      // SL per full equivalent year = remaining / remaining equivalent years.
      const slFullYear = frac(
        remaining.num * remainingYears.den,
        remaining.den * remainingYears.num,
      )
      if (fracGte(fracMul(slFullYear, equiv), dbAmount)) {
        switched = true
        straightLineFullYear = slFullYear
      }
    }
    const amount = switched ? fracMul(straightLineFullYear, equiv) : dbAmount
    proportions.push(amount)
    remaining = fracSubNonNeg(remaining, amount)
    remainingYears = fracSubNonNeg(remainingYears, equiv)
  }
  return proportions
}

function decliningBalanceRows(
  basisCents: Cents,
  placed: CalendarDay,
  recoveryMonths: number,
  method: 'DB200' | 'DB150',
  convention: DepreciationConvention,
): AnnualDepreciationRow[] {
  const table = convention === 'HALF_YEAR' ? macrsHalfYearTableBps(recoveryMonths, method) : null
  if (table) return tableRows(basisCents, placed, table)

  const recoveryYears = recoveryMonths / 12
  const calendar = decliningBalanceCalendarProportions(
    recoveryYears,
    method,
    convention,
    placed.month,
  )

  const rows: AnnualDepreciationRow[] = []
  let cumulative = frac(BigInt(0), BigInt(1))
  let previousCents = 0
  calendar.forEach((proportion, index) => {
    cumulative = fracAdd(cumulative, proportion)
    const cumulativeCents = centsTimesFraction(basisCents, cumulative)
    rows.push({ year: placed.year + index, amountCents: cumulativeCents - previousCents })
    previousCents = cumulativeCents
  })
  return rows
}

// --- disposal + prior carryover adjustments ---

function applyDisposal(
  rows: AnnualDepreciationRow[],
  placedDate: string,
  placed: CalendarDay,
  disposedDate: string,
  convention: DepreciationConvention,
): AnnualDepreciationRow[] {
  const disposed = parseCalendarDay(disposedDate, 'disposedDate')
  if (disposedDate < placedDate) {
    throw new FixedAssetError('Disposal date is before the placed-in-service date.')
  }
  if (!rows.length) return rows
  const disposalIndex = disposed.year - placed.year
  if (disposalIndex === 0) {
    if (convention === 'HALF_YEAR' || convention === 'MID_QUARTER') {
      // Fail closed: a same-year disposal under HY/MQ has no unambiguous
      // table amount; the preparer enters the final amount explicitly.
      throw new FixedAssetError(
        'Disposal in the placed-in-service year under the half-year/mid-quarter convention needs a preparer-entered amount.',
      )
    }
    const monthsOwned = disposed.month - placed.month + 1
    const partialHalfMonths =
      convention === 'MID_MONTH' ? (monthsOwned === 1 ? 1 : 2 * monthsOwned - 2) : 2 * monthsOwned
    const fullHalfMonths = firstYearEquivHalfMonths(convention, placed.month)
    const amountCents = Number(
      divRoundHalfUp(
        BigInt(rows[0].amountCents) * BigInt(partialHalfMonths),
        BigInt(fullHalfMonths),
      ),
    )
    return [{ year: rows[0].year, amountCents }]
  }
  if (disposalIndex >= rows.length) return rows
  const fraction = disposalYearFraction(convention, disposed.month)
  const truncated = rows.slice(0, disposalIndex + 1)
  const last = truncated[truncated.length - 1]
  truncated[truncated.length - 1] = {
    year: last.year,
    amountCents: centsTimesFraction(last.amountCents, fraction),
  }
  return truncated
}

function consumePriorCarryover(
  rows: AnnualDepreciationRow[],
  priorAccumulatedCents: Cents,
): AnnualDepreciationRow[] {
  let remainingPrior = priorAccumulatedCents
  const remaining: AnnualDepreciationRow[] = []
  for (const row of rows) {
    if (remainingPrior >= row.amountCents) {
      remainingPrior -= row.amountCents
      continue
    }
    remaining.push({ year: row.year, amountCents: row.amountCents - remainingPrior })
    remainingPrior = 0
  }
  return remaining
}

/** Recommended calendar-year MACRS schedule (see module header). */
export function buildRecommendedSchedule(input: DepreciationInput): RecommendedDepreciationSchedule {
  const placed = parseCalendarDay(input.placedInServiceDate, 'placedInServiceDate')
  const config = resolveConfig(input)
  const section179Cents = input.section179Cents ?? 0
  const bonus = computeDepreciableBasis(input.costBasisCents, section179Cents, input.bonusPct ?? 0)
  const priorAccumulatedDepreciationCents = input.priorAccumulatedDepreciationCents ?? 0
  assertCents(priorAccumulatedDepreciationCents, 'prior accumulated depreciation')
  if (priorAccumulatedDepreciationCents < 0) {
    throw new FixedAssetError('Prior accumulated depreciation must not be negative.')
  }
  if (priorAccumulatedDepreciationCents > bonus.depreciableBasisCents) {
    throw new FixedAssetError('Prior accumulated depreciation exceeds the depreciable basis.')
  }

  let rows: AnnualDepreciationRow[] = []
  if (config.method === 'SL' && config.recoveryMonths !== null) {
    rows = straightLineRows(
      bonus.depreciableBasisCents,
      placed,
      config.recoveryMonths,
      config.convention,
    )
  } else if (
    (config.method === 'DB200' || config.method === 'DB150') &&
    config.recoveryMonths !== null
  ) {
    rows = decliningBalanceRows(
      bonus.depreciableBasisCents,
      placed,
      config.recoveryMonths,
      config.method,
      config.convention,
    )
  }

  if (input.disposedDate) {
    rows = applyDisposal(rows, input.placedInServiceDate, placed, input.disposedDate, config.convention)
  }
  rows = consumePriorCarryover(rows, priorAccumulatedDepreciationCents)

  return {
    assetClass: input.assetClass,
    method: config.method,
    convention: config.convention,
    recoveryMonths: config.recoveryMonths,
    costBasisCents: input.costBasisCents,
    section179Cents,
    bonusCents: bonus.bonusCents,
    depreciableBasisCents: bonus.depreciableBasisCents,
    priorCarryoverCents: priorAccumulatedDepreciationCents,
    rows,
    totalScheduledCents: rows.reduce((sum, row) => sum + row.amountCents, 0),
    disclaimer: DEPRECIATION_DISCLAIMER,
  }
}

// --- mid-quarter 40% test ---

export type MidQuarterAssetInput = {
  assetClass: FixedAssetClass
  /** YYYY-MM-DD */
  placedInServiceDate: string
  /** Aggregate basis placed in service, positive magnitude cents. */
  basisCents: Cents
}

export type MidQuarterResult = {
  required: boolean
  code: 'MID_QUARTER_REQUIRED' | null
  taxYear: number
  totalNonRealBasisCents: Cents
  q4BasisCents: Cents
}

/**
 * >40% of non-real-property basis placed in Q4 of the tax year requires the
 * mid-quarter convention: `q4Basis × 100 > total × 40` (exact BigInt; 40.00%
 * itself does not trigger). Real property (LAND, 27.5/39-yr buildings) and
 * assets placed in other years are excluded.
 */
export function checkMidQuarterConvention(input: {
  taxYear: number
  assets: readonly MidQuarterAssetInput[]
}): MidQuarterResult {
  if (!Number.isSafeInteger(input.taxYear)) {
    throw new FixedAssetError(`Tax year must be an integer, got ${input.taxYear}.`)
  }
  let total = 0
  let q4 = 0
  for (const asset of input.assets) {
    if (!(FIXED_ASSET_CLASSES as readonly string[]).includes(asset.assetClass)) {
      throw new FixedAssetError(`Unknown fixed asset class: ${String(asset.assetClass)}`)
    }
    assertCents(asset.basisCents, 'mid-quarter basis')
    if (asset.basisCents < 0) throw new FixedAssetError('Mid-quarter basis must not be negative.')
    const placed = parseCalendarDay(asset.placedInServiceDate, 'placedInServiceDate')
    if (placed.year !== input.taxYear || REAL_PROPERTY_CLASSES.has(asset.assetClass)) continue
    total += asset.basisCents
    if (quarterOfMonth(placed.month) === 4) q4 += asset.basisCents
  }
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(q4)) {
    throw new FixedAssetError('Mid-quarter basis total exceeds safe integer cents.')
  }
  const required =
    total > 0 && BigInt(q4) * BigInt(100) > BigInt(total) * BigInt(40)
  return {
    required,
    code: required ? 'MID_QUARTER_REQUIRED' : null,
    taxYear: input.taxYear,
    totalNonRealBasisCents: total,
    q4BasisCents: q4,
  }
}

// --- monthly posting spread ---

/**
 * Spread an approved annual amount over the active months of a calendar year
 * (placed-in-service month through December, or through the disposal month)
 * by largest remainder: the earliest months absorb leftover cents, so the
 * monthly rows sum to the annual amount exactly.
 */
export function spreadAnnualDepreciation(input: {
  annualCents: Cents
  year: number
  placedInServiceDate?: string | null
  disposedDate?: string | null
}): MonthlyDepreciationRow[] {
  assertCents(input.annualCents, 'annual depreciation')
  if (input.annualCents < 0) throw new FixedAssetError('Annual depreciation must not be negative.')
  if (!Number.isSafeInteger(input.year)) {
    throw new FixedAssetError(`Year must be an integer, got ${input.year}.`)
  }
  let startMonth = 1
  let endMonth = 12
  if (input.placedInServiceDate) {
    const placed = parseCalendarDay(input.placedInServiceDate, 'placedInServiceDate')
    if (input.year === placed.year) startMonth = placed.month
    else if (input.year < placed.year) {
      throw new FixedAssetError(`No active months in ${input.year}: asset placed in ${placed.year}.`)
    }
  }
  if (input.disposedDate) {
    const disposed = parseCalendarDay(input.disposedDate, 'disposedDate')
    if (input.year === disposed.year) endMonth = disposed.month
    else if (input.year > disposed.year) {
      throw new FixedAssetError(`No active months in ${input.year}: asset disposed in ${disposed.year}.`)
    }
  }
  if (endMonth < startMonth) {
    throw new FixedAssetError(`No active months in ${input.year} for this asset's service period.`)
  }
  const monthCount = endMonth - startMonth + 1
  const base = Number(BigInt(input.annualCents) / BigInt(monthCount))
  const leftover = input.annualCents - base * monthCount
  const rows: MonthlyDepreciationRow[] = []
  for (let month = startMonth; month <= endMonth; month++) {
    rows.push({
      month: `${input.year}-${String(month).padStart(2, '0')}`,
      amountCents: base + (month - startMonth < leftover ? 1 : 0),
    })
  }
  return rows
}

/** Monthly recommended rows for every scheduled year (zero rows omitted). */
export function buildMonthlyRecommendedSchedule(
  input: DepreciationInput,
): MonthlyDepreciationRow[] {
  const schedule = buildRecommendedSchedule(input)
  const monthly: MonthlyDepreciationRow[] = []
  for (const row of schedule.rows) {
    if (row.amountCents === 0) continue
    monthly.push(
      ...spreadAnnualDepreciation({
        annualCents: row.amountCents,
        year: row.year,
        placedInServiceDate: input.placedInServiceDate,
        disposedDate: input.disposedDate ?? null,
      }),
    )
  }
  return monthly
}

// --- disposal gain/loss ---

export type DisposalComputation = {
  depreciableBasisCents: Cents
  bonusCents: Cents
  section179Cents: Cents
  totalRecoveredCents: Cents
  /** cost − §179 − bonus − prior − posted. */
  netBookValueCents: Cents
  saleProceedsCents: Cents
  /** saleProceeds − netBookValue (positive = gain, negative = loss). */
  gainLossCents: Cents
  gainLossKind: 'GAIN' | 'LOSS' | 'ZERO'
}

/**
 * NBV and gain/loss at disposal. `postedDepreciationCents` is depreciation
 * already posted on the depreciable basis (excluding §179/bonus, which are
 * recovered at election); prior + posted may not exceed the basis.
 */
export function computeDisposalGainLoss(input: {
  costBasisCents: Cents
  section179Cents?: Cents
  bonusPct?: number
  priorAccumulatedDepreciationCents?: Cents
  postedDepreciationCents: Cents
  /** YYYY-MM-DD (validated; the amount math is date-independent). */
  disposedDate: string
  saleProceedsCents: Cents
}): DisposalComputation {
  parseCalendarDay(input.disposedDate, 'disposedDate')
  const section179Cents = input.section179Cents ?? 0
  const basis = computeDepreciableBasis(input.costBasisCents, section179Cents, input.bonusPct ?? 0)
  const priorAccumulatedDepreciationCents = input.priorAccumulatedDepreciationCents ?? 0
  assertCents(priorAccumulatedDepreciationCents, 'prior accumulated depreciation')
  assertCents(input.postedDepreciationCents, 'posted depreciation')
  assertCents(input.saleProceedsCents, 'sale proceeds')
  if (priorAccumulatedDepreciationCents < 0 || input.postedDepreciationCents < 0) {
    throw new FixedAssetError('Prior and posted depreciation must not be negative.')
  }
  if (priorAccumulatedDepreciationCents + input.postedDepreciationCents > basis.depreciableBasisCents) {
    throw new FixedAssetError('Prior plus posted depreciation exceeds the depreciable basis.')
  }
  if (input.saleProceedsCents < 0) throw new FixedAssetError('Sale proceeds must not be negative.')
  const totalRecoveredCents =
    section179Cents +
    basis.bonusCents +
    priorAccumulatedDepreciationCents +
    input.postedDepreciationCents
  const netBookValueCents = input.costBasisCents - totalRecoveredCents
  const gainLossCents = input.saleProceedsCents - netBookValueCents
  return {
    depreciableBasisCents: basis.depreciableBasisCents,
    bonusCents: basis.bonusCents,
    section179Cents,
    totalRecoveredCents,
    netBookValueCents,
    saleProceedsCents: input.saleProceedsCents,
    gainLossCents,
    gainLossKind: gainLossCents > 0 ? 'GAIN' : gainLossCents < 0 ? 'LOSS' : 'ZERO',
  }
}
