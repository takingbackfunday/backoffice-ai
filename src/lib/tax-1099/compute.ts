/**
 * 1099-NEC readiness core (SDD §3.13, gate 1) — pure, database-free.
 *
 * Candidates are defined positively: outflow ledger lines in the service
 * groups, owner-tagged categories, or CAPITAL_PURCHASE lines to a
 * 1099-trackable vendor. Supplies/goods, rent, utilities, taxes, insurance,
 * interest and HOA lines, and TRANSFER / CARD_PAYMENT / LOAN_PRINCIPAL /
 * OWNER_DRAW / DEPOSIT_RETURNED roles, are never candidates. Card/network
 * payments are excluded from candidate totals into `excludedNetworkCents`
 * (personal P2P payments may still be the payer's to report — the preparer
 * determines). This module decides readiness only; it never files anything.
 *
 * Scope (in-year, non-PERSONAL lines) is the caller's job to select; the
 * year and personal-workspace filters are re-checked here so a caller bug
 * cannot leak out-of-scope lines into the report.
 */
import { assertCents, type Cents } from '@/lib/tax-close/types'
import { meetsThreshold, thresholdCentsForYear } from './thresholds'

export const TAX_1099_DISCLAIMER =
  'Potentially reportable — reporting applies only to payments made in the course of a trade or business; the preparer determines.'

export const TAX_CLASSIFICATION_VALUES = [
  'INDIVIDUAL_SOLE_PROP',
  'LLC_SINGLE_MEMBER',
  'LLC_PARTNERSHIP',
  'LLC_S_CORP',
  'LLC_C_CORP',
  'PARTNERSHIP',
  'S_CORP',
  'C_CORP',
  'TAX_EXEMPT',
  'GOVERNMENT',
  'UNKNOWN',
] as const

/** Mirrors the `VendorTaxClassification` enum (SDD §2.2). */
export type TaxClassification =
  | 'INDIVIDUAL_SOLE_PROP'
  | 'LLC_SINGLE_MEMBER'
  | 'LLC_PARTNERSHIP'
  | 'LLC_S_CORP'
  | 'LLC_C_CORP'
  | 'PARTNERSHIP'
  | 'S_CORP'
  | 'C_CORP'
  | 'TAX_EXEMPT'
  | 'GOVERNMENT'
  | 'UNKNOWN'

export type Tax1099Status =
  | 'READY'
  | 'MISSING_W9'
  | 'MISSING_TIN'
  | 'MISSING_ADDRESS'
  | 'UNKNOWN_CLASSIFICATION'
  | 'BELOW_THRESHOLD'
  | 'EXEMPT'
  | 'UNLINKED_PAYEE_REVIEW'

/** Line-level statement roles that are never 1099 candidates. */
const EXCLUDED_ROLES = new Set(['TRANSFER', 'CARD_PAYMENT', 'LOAN_PRINCIPAL', 'OWNER_DRAW', 'DEPOSIT_RETURNED', 'ESCROW'])

/** Exempt classifications — attorneys are always listed regardless (§3.13.5). */
const EXEMPT_CLASSIFICATIONS = new Set(['C_CORP', 'S_CORP', 'LLC_C_CORP', 'LLC_S_CORP', 'TAX_EXEMPT', 'GOVERNMENT'])

/**
 * Service groups (positive candidates), matched on the normalized category
 * group name. `commissions & fees` is the seeded sibling of `commissions`
 * and is included deliberately; contract labor is reachable via owner-tagged
 * categories, per the SDD's positive list.
 */
const SERVICE_GROUPS = new Set([
  'repairs',
  'cleaning & maintenance',
  'landscaping & grounds',
  'management fees',
  'commissions',
  'commissions & fees',
  'legal & other professional fees',
])

/** Never-candidate groups (SDD §3.13.2), matched on the normalized group name. */
const EXCLUDED_GROUPS = new Set([
  'supplies',
  'goods',
  'utilities',
  'taxes',
  'insurance',
  'interest',
  'mortgage interest',
  'other interest',
  'hoa & condo fees',
])

/**
 * Versioned card/network payment patterns (SDD §3.13.3). The version stamps
 * every report so a pattern change is visible against prior runs; Zelle,
 * ACH, checks and cash deliberately stay on the reportable path.
 */
export const NETWORK_PATTERN_VERSION = '2026.1'

const NETWORK_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: 'pos', pattern: /\bpos\b/i },
  { label: 'debit-card', pattern: /debit\s*-?\s*card/i },
  { label: 'paypal', pattern: /paypal/i },
  { label: 'venmo', pattern: /venmo/i },
  { label: 'square', pattern: /\bsquare\b/i },
  { label: 'stripe', pattern: /stripe/i },
  { label: 'cash-app', pattern: /cash\s*app/i },
]

export type NetworkDisposition = 'REPORTABLE' | 'NETWORK'

export type Tax1099LineInput = {
  lineId: string
  /** UTC calendar day, `YYYY-MM-DD`. */
  date: string
  /** Signed cents; only outflows (negative) can be candidates. */
  amountCents: Cents
  categoryId: string | null
  categoryGroupName: string | null
  /** Category `statementRole`, e.g. `CAPITAL_PURCHASE`; null when unset. */
  statementRole: string | null
  /** Account type enum value, e.g. `CREDIT_CARD`, `CHECKING`. */
  accountType: string
  description: string
  payeeId: string | null
  payeeName?: string | null
  /** `Payee.vendorId` — vendor linked for this payee, if any. */
  payeeVendorId: string | null
  /** `Bill.vendorId` when the line pays a bill; wins over the payee link. */
  billVendorId: string | null
  workspaceIsPersonal: boolean
}

export type Tax1099VendorInput = {
  id: string
  name: string
  taxClassification: TaxClassification
  isAttorney: boolean
  is1099Trackable: boolean
  hasMailingAddress: boolean
  /** Status only — TIN digits never enter this module (SDD §7). */
  tinStatus: 'PRESENT' | 'MISSING'
  hasW9: boolean
}

export type Tax1099ComputeInput = {
  taxYear: number
  lines: readonly Tax1099LineInput[]
  vendors: readonly Tax1099VendorInput[]
  /** Categories the owner has marked 1099-trackable. */
  ownerTaggedCategoryIds?: ReadonlySet<string>
  /** Per-payee payment-method overrides; win over account type and patterns. */
  networkOverridesByPayeeId?: Readonly<Record<string, NetworkDisposition>>
}

export type Tax1099Row = {
  key: string
  vendorId: string | null
  payeeId: string | null
  /** Vendor name, else payee name; null for lines with neither. */
  label: string | null
  /** Candidate total on the reportable path, positive magnitude cents. */
  totalCents: Cents
  /** Candidate amount excluded as card/network payments (>= 0). */
  excludedNetworkCents: Cents
  candidateLineCount: number
  excludedNetworkLineCount: number
  status: Tax1099Status
  /** Vendor buckets only; unlinked payee rows carry null (MCP maps accordingly). */
  tinStatus: 'PRESENT' | 'MISSING' | null
}

export type Tax1099Report = {
  taxYear: number
  thresholdCents: Cents
  networkPatternVersion: string
  disclaimer: string
  rows: Tax1099Row[]
  totals: {
    /** Σ candidate totals across all buckets (reportable path). */
    candidateCents: Cents
    /** Σ excluded card/network candidate amounts. */
    excludedNetworkCents: Cents
    /** Σ totals at/above threshold (the "potentially reportable" population). */
    atOrAboveThresholdCents: Cents
    readyCents: Cents
    rowCount: number
  }
}

function normalize(value: string | null | undefined): string {
  return (value ?? '').trim().toLowerCase()
}

function isExcludedGroup(normalizedGroup: string): boolean {
  if (EXCLUDED_GROUPS.has(normalizedGroup)) return true
  // Seeded rent groups are `Rent — business property` / `Rent — vehicles & equipment`.
  return normalizedGroup === 'rent' || normalizedGroup.startsWith('rent —') || normalizedGroup.startsWith('rent -')
}

/** True when the line looks like a card/network payment (SDD §3.13.3). */
export function isNetworkPaymentLine(line: Pick<Tax1099LineInput, 'accountType' | 'description'>): boolean {
  if (line.accountType === 'CREDIT_CARD' || line.accountType === 'DEBIT_CARD') return true
  return NETWORK_PATTERNS.some(({ pattern }) => pattern.test(line.description))
}

type Bucket = {
  key: string
  vendorId: string | null
  payeeId: string | null
  label: string | null
  totalCents: Cents
  excludedNetworkCents: Cents
  candidateLineCount: number
  excludedNetworkLineCount: number
}

function vendorStatus(
  vendor: Tax1099VendorInput,
  totalCents: Cents,
  thresholdCents: Cents,
): Tax1099Status {
  // Attorneys are always listed: they bypass both classification exemptions
  // and the trackable opt-out (§3.13.5).
  if (!vendor.isAttorney && (EXEMPT_CLASSIFICATIONS.has(vendor.taxClassification) || !vendor.is1099Trackable)) {
    return 'EXEMPT'
  }
  if (!meetsThreshold(totalCents, thresholdCents)) return 'BELOW_THRESHOLD'
  // Pinned readiness order: classification first (reportability itself is
  // undecided), then the W-9 (which carries TIN + address), then TIN, then address.
  if (vendor.taxClassification === 'UNKNOWN') return 'UNKNOWN_CLASSIFICATION'
  if (!vendor.hasW9) return 'MISSING_W9'
  if (vendor.tinStatus !== 'PRESENT') return 'MISSING_TIN'
  if (!vendor.hasMailingAddress) return 'MISSING_ADDRESS'
  return 'READY'
}

/**
 * Compute the 1099 readiness report for one tax year. Pure: callers select
 * in-scope ledger lines (tax-close accounts or owner-marked business
 * accounts) and vendor/payee links; this function applies the candidate,
 * payment-method, threshold and status rules exactly.
 */
export function compute1099Readiness(input: Tax1099ComputeInput): Tax1099Report {
  const thresholdCents = thresholdCentsForYear(input.taxYear)
  const vendorsById = new Map(input.vendors.map((vendor) => [vendor.id, vendor]))
  const tagged = input.ownerTaggedCategoryIds ?? new Set<string>()
  const overrides = input.networkOverridesByPayeeId ?? {}
  const buckets = new Map<string, Bucket>()

  const bucketFor = (line: Tax1099LineInput, vendorId: string | null): Bucket => {
    const key = vendorId ? `vendor:${vendorId}` : line.payeeId ? `payee:${line.payeeId}` : 'unlinked:none'
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = {
        key,
        vendorId,
        payeeId: vendorId ? line.payeeId : line.payeeId,
        label: vendorId ? (vendorsById.get(vendorId)?.name ?? line.payeeName ?? null) : (line.payeeName ?? null),
        totalCents: 0,
        excludedNetworkCents: 0,
        candidateLineCount: 0,
        excludedNetworkLineCount: 0,
      }
      buckets.set(key, bucket)
    }
    return bucket
  }

  for (const line of input.lines) {
    assertCents(line.amountCents, 'line amount')
    if (line.amountCents >= 0) continue // inflows and refunds are never candidates
    if (Number(line.date.slice(0, 4)) !== input.taxYear) continue
    if (line.workspaceIsPersonal) continue

    const role = normalize(line.statementRole).toUpperCase()
    if (EXCLUDED_ROLES.has(role)) continue

    const group = normalize(line.categoryGroupName)
    if (isExcludedGroup(group)) continue // never-candidate groups win over every positive rule

    const vendorId = line.billVendorId ?? line.payeeVendorId ?? null
    const vendor = vendorId ? vendorsById.get(vendorId) : undefined

    const isCapitalPurchase = role === 'CAPITAL_PURCHASE'
    if (isCapitalPurchase && vendor && !vendor.is1099Trackable && !vendor.isAttorney) continue

    const positive =
      isCapitalPurchase ||
      SERVICE_GROUPS.has(group) ||
      (line.categoryId !== null && tagged.has(line.categoryId))
    if (!positive) continue

    const magnitude = -line.amountCents
    const override = line.payeeId ? overrides[line.payeeId] : undefined
    const network = override ? override === 'NETWORK' : isNetworkPaymentLine(line)

    const bucket = bucketFor(line, vendorId)
    if (network) {
      bucket.excludedNetworkCents += magnitude
      bucket.excludedNetworkLineCount += 1
    } else {
      bucket.totalCents += magnitude
      bucket.candidateLineCount += 1
    }
  }

  const rows: Tax1099Row[] = [...buckets.values()].map((bucket) => {
    const vendor = bucket.vendorId ? vendorsById.get(bucket.vendorId) : undefined
    let status: Tax1099Status
    if (vendor) {
      status = vendorStatus(vendor, bucket.totalCents, thresholdCents)
    } else if (bucket.vendorId) {
      // Dangling vendor link (vendor row not supplied): treat like unknown classification.
      status = meetsThreshold(bucket.totalCents, thresholdCents) ? 'UNKNOWN_CLASSIFICATION' : 'BELOW_THRESHOLD'
    } else {
      status = meetsThreshold(bucket.totalCents, thresholdCents) ? 'UNLINKED_PAYEE_REVIEW' : 'BELOW_THRESHOLD'
    }
    return {
      key: bucket.key,
      vendorId: bucket.vendorId,
      payeeId: bucket.payeeId,
      label: bucket.label,
      totalCents: bucket.totalCents,
      excludedNetworkCents: bucket.excludedNetworkCents,
      candidateLineCount: bucket.candidateLineCount,
      excludedNetworkLineCount: bucket.excludedNetworkLineCount,
      status,
      tinStatus: vendor ? vendor.tinStatus : null,
    }
  })

  rows.sort((a, b) =>
    b.totalCents - a.totalCents ||
    (a.label ?? '').localeCompare(b.label ?? '') ||
    a.key.localeCompare(b.key),
  )

  return {
    taxYear: input.taxYear,
    thresholdCents,
    networkPatternVersion: NETWORK_PATTERN_VERSION,
    disclaimer: TAX_1099_DISCLAIMER,
    rows,
    totals: {
      candidateCents: rows.reduce((sum, row) => sum + row.totalCents, 0),
      excludedNetworkCents: rows.reduce((sum, row) => sum + row.excludedNetworkCents, 0),
      atOrAboveThresholdCents: rows
        .filter((row) => meetsThreshold(row.totalCents, thresholdCents))
        .reduce((sum, row) => sum + row.totalCents, 0),
      readyCents: rows.filter((row) => row.status === 'READY').reduce((sum, row) => sum + row.totalCents, 0),
      rowCount: rows.length,
    },
  }
}
