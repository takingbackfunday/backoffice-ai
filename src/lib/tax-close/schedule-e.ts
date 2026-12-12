/**
 * Per-property IRS Schedule E (Part I, Lines 3–21) workpaper — pure engine.
 *
 * Maps allocated cash lines (rent_income / expense) to canonical Schedule E
 * lines. Cash amounts tie to the bank-to-tax bridge by treatment: income
 * lines carry the signed rent_income cents, expense lines carry the negated
 * expense cents (a positive magnitude, net of any credit offsets inside the
 * line). Non-cash adjustments (forfeited/applied deposit income, mileage,
 * posted depreciation, PITI escrow disbursements) are
 * segregated into `directNonCashCents` so the cash bridge never breaks.
 *
 * Candidate workpaper only — before Form 8582 / PAL limitations; the
 * preparer's return governs.
 */

import { Cents, assertCents } from './types'

export const SCHEDULE_E_DISCLAIMER =
  'Candidate Schedule E workpaper — before Form 8582 / PAL limitations; preparer verifies.'

export const SCHEDULE_E_LINE_CODES = [
  'LINE_3_RENTS',
  'LINE_4_ROYALTIES',
  'LINE_5_ADVERTISING',
  'LINE_6_AUTO_TRAVEL',
  'LINE_7_CLEANING_MAINTENANCE',
  'LINE_8_COMMISSIONS',
  'LINE_9_INSURANCE',
  'LINE_10_LEGAL_PROFESSIONAL',
  'LINE_11_MANAGEMENT_FEES',
  'LINE_12_MORTGAGE_INTEREST',
  'LINE_13_OTHER_INTEREST',
  'LINE_14_REPAIRS',
  'LINE_15_SUPPLIES',
  'LINE_16_TAXES',
  'LINE_17_UTILITIES',
  'LINE_18_DEPRECIATION',
  'LINE_19_OTHER',
] as const

export type ScheduleELineCode = (typeof SCHEDULE_E_LINE_CODES)[number]

export const SCHEDULE_E_LINE_META: Record<ScheduleELineCode, { lineNumber: number; label: string }> = {
  LINE_3_RENTS: { lineNumber: 3, label: 'Rents received' },
  LINE_4_ROYALTIES: { lineNumber: 4, label: 'Royalties received' },
  LINE_5_ADVERTISING: { lineNumber: 5, label: 'Advertising' },
  LINE_6_AUTO_TRAVEL: { lineNumber: 6, label: 'Auto and travel' },
  LINE_7_CLEANING_MAINTENANCE: { lineNumber: 7, label: 'Cleaning and maintenance' },
  LINE_8_COMMISSIONS: { lineNumber: 8, label: 'Commissions' },
  LINE_9_INSURANCE: { lineNumber: 9, label: 'Insurance' },
  LINE_10_LEGAL_PROFESSIONAL: { lineNumber: 10, label: 'Legal and other professional fees' },
  LINE_11_MANAGEMENT_FEES: { lineNumber: 11, label: 'Management fees' },
  LINE_12_MORTGAGE_INTEREST: { lineNumber: 12, label: 'Mortgage interest paid to banks' },
  LINE_13_OTHER_INTEREST: { lineNumber: 13, label: 'Other interest' },
  LINE_14_REPAIRS: { lineNumber: 14, label: 'Repairs' },
  LINE_15_SUPPLIES: { lineNumber: 15, label: 'Supplies' },
  LINE_16_TAXES: { lineNumber: 16, label: 'Taxes' },
  LINE_17_UTILITIES: { lineNumber: 17, label: 'Utilities' },
  LINE_18_DEPRECIATION: { lineNumber: 18, label: 'Depreciation expense or depletion' },
  LINE_19_OTHER: { lineNumber: 19, label: 'Other' },
}

const INCOME_LINE_CODES: ReadonlySet<string> = new Set(['LINE_3_RENTS', 'LINE_4_ROYALTIES'])

/** Lowercase, collapse whitespace/punctuation runs — group names are owner data. */
export function normalizeScheduleName(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

/**
 * Canonical CategoryGroup → Schedule E line mapping (seeded groups plus the
 * close synonyms in the SDD). Anything absent falls back deterministically
 * to Line 19 with its description preserved — no allocated dollar is dropped.
 */
export const SCHEDULE_E_GROUP_TO_LINE: Record<string, ScheduleELineCode> = {
  advertising: 'LINE_5_ADVERTISING',
  'auto and travel': 'LINE_6_AUTO_TRAVEL',
  'car and truck expenses': 'LINE_6_AUTO_TRAVEL',
  'cleaning and maintenance': 'LINE_7_CLEANING_MAINTENANCE',
  'landscaping and grounds': 'LINE_7_CLEANING_MAINTENANCE',
  commissions: 'LINE_8_COMMISSIONS',
  'commissions and fees': 'LINE_8_COMMISSIONS',
  insurance: 'LINE_9_INSURANCE',
  'legal and other professional fees': 'LINE_10_LEGAL_PROFESSIONAL',
  'management fees': 'LINE_11_MANAGEMENT_FEES',
  'mortgage interest': 'LINE_12_MORTGAGE_INTEREST',
  'other interest': 'LINE_13_OTHER_INTEREST',
  repairs: 'LINE_14_REPAIRS',
  supplies: 'LINE_15_SUPPLIES',
  taxes: 'LINE_16_TAXES',
  utilities: 'LINE_17_UTILITIES',
  'depreciation and section 179': 'LINE_18_DEPRECIATION',
}

export type ScheduleELineResolveInput = {
  treatment: 'rent_income' | 'expense'
  categoryName?: string | null
  groupName?: string | null
  scheduleELineOverride?: string | null
}

/**
 * Deterministic line resolution. Precedence: rent_income always lands on
 * Line 3 (or Line 4 for a Royalties category); for expenses an explicit
 * category override wins (expense lines only), then the canonical group
 * mapping, then Line 19.
 */
export function resolveScheduleELine(input: ScheduleELineResolveInput): ScheduleELineCode {
  if (input.treatment === 'rent_income') {
    return normalizeScheduleName(input.categoryName) === 'royalties' ? 'LINE_4_ROYALTIES' : 'LINE_3_RENTS'
  }
  const override = input.scheduleELineOverride ?? null
  if (override && (SCHEDULE_E_LINE_CODES as readonly string[]).includes(override) && !INCOME_LINE_CODES.has(override)) {
    return override as ScheduleELineCode
  }
  const group = SCHEDULE_E_GROUP_TO_LINE[normalizeScheduleName(input.groupName)]
  return group ?? 'LINE_19_OTHER'
}

export type ScheduleECashLineInput = {
  workspaceId: string
  treatment: 'rent_income' | 'expense'
  /** Signed ledger cents: rent positive, expenses negative. */
  amountCents: Cents
  categoryName?: string | null
  groupName?: string | null
  scheduleELineOverride?: string | null
}

export type ScheduleENonCashLineInput = {
  workspaceId: string
  /** Deposit income → Line 3, mileage → Line 6, depreciation → Line 18, escrow tax → Line 16, escrow insurance/PMI → Line 9, other escrow → Line 19. */
  kind: 'DEPOSIT_INCOME' | 'MILEAGE' | 'DEPRECIATION' | 'ESCROW_TAX' | 'ESCROW_INSURANCE' | 'ESCROW_OTHER'
  /** Positive magnitude cents. */
  amountCents: Cents
  label: string
}

const NON_CASH_KIND_TO_LINE: Record<ScheduleENonCashLineInput['kind'], ScheduleELineCode> = {
  DEPOSIT_INCOME: 'LINE_3_RENTS',
  MILEAGE: 'LINE_6_AUTO_TRAVEL',
  DEPRECIATION: 'LINE_18_DEPRECIATION',
  ESCROW_TAX: 'LINE_16_TAXES',
  ESCROW_INSURANCE: 'LINE_9_INSURANCE',
  ESCROW_OTHER: 'LINE_19_OTHER',
}

export type ScheduleELineRow = {
  lineCode: ScheduleELineCode
  lineNumber: number
  label: string
  directCashCents: Cents
  directNonCashCents: Cents
  proratedOverheadCents: Cents
  totalCents: Cents
}

export type Line19DetailRow = {
  workspaceId: string
  description: string
  directCashCents: Cents
  directNonCashCents: Cents
  proratedOverheadCents: Cents
  totalCents: Cents
}

export type PropertyScheduleE = {
  workspaceId: string
  lines: ScheduleELineRow[]
  line19Detail: Line19DetailRow[]
  line20TotalExpensesCents: Cents
  line21CandidateNetCents: Cents
}

export type ScheduleEWorkpaper = {
  disclaimer: string
  properties: PropertyScheduleE[]
  sharedOverhead: PropertyScheduleE | null
}

export type ScheduleEBuildInput = {
  cashLines: ScheduleECashLineInput[]
  nonCashLines?: ScheduleENonCashLineInput[]
  /** Workspace accounting role by ID; anything other than STANDARD/SHARED_OVERHEAD is excluded. */
  workspaceRole: (workspaceId: string) => 'STANDARD' | 'SHARED_OVERHEAD' | 'OTHER'
}

function line19Description(groupName?: string | null, categoryName?: string | null): string {
  const group = groupName?.trim()
  const category = categoryName?.trim()
  if (group && category && normalizeScheduleName(group) !== normalizeScheduleName(category)) {
    return `${group}: ${category}`
  }
  return category ?? group ?? 'Other'
}

/** A zeroed Schedule E column (e.g. a proration target with no direct lines). */
export function emptyScheduleEProperty(workspaceId: string): PropertyScheduleE {
  return emptyProperty(workspaceId)
}

function emptyProperty(workspaceId: string): PropertyScheduleE {
  return {
    workspaceId,
    lines: SCHEDULE_E_LINE_CODES.map(lineCode => ({
      lineCode,
      lineNumber: SCHEDULE_E_LINE_META[lineCode].lineNumber,
      label: SCHEDULE_E_LINE_META[lineCode].label,
      directCashCents: 0,
      directNonCashCents: 0,
      proratedOverheadCents: 0,
      totalCents: 0,
    })),
    line19Detail: [],
    line20TotalExpensesCents: 0,
    line21CandidateNetCents: 0,
  }
}

function finalizeTotals(property: PropertyScheduleE): void {
  for (const line of property.lines) {
    line.totalCents = line.directCashCents + line.directNonCashCents + line.proratedOverheadCents
  }
  for (const row of property.line19Detail) {
    row.totalCents = row.directCashCents + row.directNonCashCents + row.proratedOverheadCents
  }
  property.line20TotalExpensesCents = property.lines
    .filter(line => line.lineNumber >= 5 && line.lineNumber <= 19)
    .reduce((sum, line) => sum + line.totalCents, 0)
  const income = property.lines
    .filter(line => line.lineNumber === 3 || line.lineNumber === 4)
    .reduce((sum, line) => sum + line.totalCents, 0)
  property.line21CandidateNetCents = income - property.line20TotalExpensesCents
}

/** Recompute derived totals after prorated amounts are applied in place. */
export function finalizeScheduleEProperty(property: PropertyScheduleE): void {
  finalizeTotals(property)
}

function addLine19Detail(property: PropertyScheduleE, description: string, cash: Cents, nonCash: Cents): void {
  const existing = property.line19Detail.find(row => row.description === description)
  if (existing) {
    existing.directCashCents += cash
    existing.directNonCashCents += nonCash
    return
  }
  property.line19Detail.push({
    workspaceId: property.workspaceId,
    description,
    directCashCents: cash,
    directNonCashCents: nonCash,
    proratedOverheadCents: 0,
    totalCents: 0,
  })
}

/**
 * Assemble the workpaper. Properties are sorted by workspaceId; a
 * SHARED_OVERHEAD column is kept separate (unprorated) unless proration is
 * applied on top by `prorateSharedOverhead` in ./proration.
 */
export function buildScheduleE(input: ScheduleEBuildInput): ScheduleEWorkpaper {
  const byWorkspace = new Map<string, PropertyScheduleE>()
  const propertyFor = (workspaceId: string): PropertyScheduleE => {
    const existing = byWorkspace.get(workspaceId)
    if (existing) return existing
    const created = emptyProperty(workspaceId)
    byWorkspace.set(workspaceId, created)
    return created
  }

  for (const line of input.cashLines) {
    assertCents(line.amountCents, 'schedule-e cash line')
    const role = input.workspaceRole(line.workspaceId)
    if (role !== 'STANDARD' && role !== 'SHARED_OVERHEAD') continue
    const code = resolveScheduleELine(line)
    const cashCents = line.treatment === 'rent_income' ? line.amountCents : -line.amountCents
    const property = propertyFor(line.workspaceId)
    const row = property.lines.find(entry => entry.lineCode === code)!
    row.directCashCents += cashCents
    if (code === 'LINE_19_OTHER') {
      addLine19Detail(property, line19Description(line.groupName, line.categoryName), cashCents, 0)
    }
  }

  for (const item of input.nonCashLines ?? []) {
    assertCents(item.amountCents, 'schedule-e non-cash line')
    const role = input.workspaceRole(item.workspaceId)
    if (role !== 'STANDARD' && role !== 'SHARED_OVERHEAD') continue
    const property = propertyFor(item.workspaceId)
    // Non-cash kinds land on their own Schedule E line (deposit income is
    // rents-received income on Line 3; mileage Line 6; depreciation Line 18;
    // escrow disbursements Lines 16/9/19). They never touch directCashCents,
    // so the bank-to-tax bridge still ties. Line 19 non-cash (other escrow)
    // itemizes by label so Σ detail still equals the Line 19 total — and
    // SHARED_OVERHEAD escrow detail prorates by description like cash.
    const code = NON_CASH_KIND_TO_LINE[item.kind]
    const row = property.lines.find(entry => entry.lineCode === code)!
    row.directNonCashCents += item.amountCents
    if (code === 'LINE_19_OTHER') {
      addLine19Detail(property, item.label, 0, item.amountCents)
    }
  }

  for (const property of byWorkspace.values()) {
    property.line19Detail.sort((a, b) => a.description.localeCompare(b.description))
    finalizeTotals(property)
  }

  const properties = [...byWorkspace.values()]
    .filter(property => input.workspaceRole(property.workspaceId) === 'STANDARD')
    .sort((a, b) => a.workspaceId.localeCompare(b.workspaceId))
  const overhead = [...byWorkspace.values()]
    .filter(property => input.workspaceRole(property.workspaceId) === 'SHARED_OVERHEAD')
    .sort((a, b) => a.workspaceId.localeCompare(b.workspaceId))
  // The bridge ties across every standard property plus the overhead pool;
  // multiple overhead workspaces fold into the first (sorted) column only if
  // they share an ID — distinct overhead workspaces are kept summed into one
  // preparer column by the caller merging roles. Here: merge deterministically.
  let sharedOverhead: PropertyScheduleE | null = null
  if (overhead.length === 1) {
    sharedOverhead = overhead[0]
  } else if (overhead.length > 1) {
    sharedOverhead = emptyProperty(overhead.map(property => property.workspaceId).join('+'))
    for (const source of overhead) {
      for (const [index, line] of source.lines.entries()) {
        sharedOverhead.lines[index].directCashCents += line.directCashCents
        sharedOverhead.lines[index].directNonCashCents += line.directNonCashCents
      }
      for (const detail of source.line19Detail) {
        addLine19Detail(sharedOverhead, detail.description, detail.directCashCents, detail.directNonCashCents)
      }
    }
    finalizeTotals(sharedOverhead)
  }

  return { disclaimer: SCHEDULE_E_DISCLAIMER, properties, sharedOverhead }
}
