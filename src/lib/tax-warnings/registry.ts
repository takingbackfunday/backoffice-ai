import type { StatementRole } from '@/lib/financial-statements/types'
import { isScheduleUnit } from '@/lib/workspaces/accounting-role'

export type WarningRow = {
  transactionId: string
  amountCents: number
  date: string
  currency: string
  description: string
  category: { id: string; name: string; groupName: string; groupTaxType: string | null; statementRole: StatementRole | null } | null
  project?: Parameters<typeof isScheduleUnit>[0] & { id: string }
  payeeId?: string | null
  vehicleKey?: string | null
  monthlyRentCents?: number | null
  pendingRole?: StatementRole
  matchedMovement?: boolean
  personalProject?: boolean
  classifiedBucket?: string
}

export function isRentCategory(category: WarningRow['category']) {
  return category?.groupTaxType === 'income' && /\brents?\b|\brental income\b/i.test(`${category.name} ${category.groupName}`)
}

export function isDepositHeldCategory(category: WarningRow['category']) {
  return !!category && (category.statementRole === 'DEPOSIT_HELD' ||
    (!category.statementRole && /\b(?:security\s+)?deposits?\b/i.test(category.name)))
}

const legacyMessages = {
  INTEREST_AS_RENT: 'An income row that looks like interest is booked in a rent category; confirm the category.',
  MATCHED_MOVEMENT_ON_PL: 'A matched transfer or card payment has a P&L-typed category; confirm the movement is not income or an expense.',
  PERSONAL_PROJECT_PL: 'P&L-typed activity is booked on a personal project; it is treated as owner equity, not revenue or expense.',
}

/** The statements adapter supplies the effective bucket and allocated amount. */
export function statementWarningRules(input: {
  description: string; categoryName: string | null; groupName: string | null; amountCents: number
  bucket?: string; plTyped?: boolean; matchedMovement?: boolean; personalProject?: boolean
}, capitalThresholdCents = 250_000) {
  const { description, categoryName, groupName, amountCents, bucket, plTyped, matchedMovement, personalProject } = input
  const warnings: { code: keyof typeof legacyMessages | 'CAPITAL_CANDIDATE'; message: string }[] = []
  const add = (code: keyof typeof legacyMessages) => warnings.push({ code, message: legacyMessages[code] })
  if (matchedMovement && plTyped) add('MATCHED_MOVEMENT_ON_PL')
  else if (personalProject && plTyped) add('PERSONAL_PROJECT_PL')
  if (amountCents !== 0 && bucket === 'REVENUE' && /\binterest\b/i.test(description) && /rent/i.test(`${categoryName ?? ''} ${groupName ?? ''}`)) add('INTEREST_AS_RENT')
  if (amountCents !== 0 && bucket === 'EXPENSE' && Math.abs(amountCents) >= capitalThresholdCents && /repair|maintenance/i.test(`${categoryName ?? ''} ${groupName ?? ''}`)) {
    warnings.push({ code: 'CAPITAL_CANDIDATE', message: `A repair or maintenance row of ${(Math.abs(amountCents) / 100).toFixed(2)} may be a capital improvement; the owner decides.` })
  }
  return warnings
}

const guidance = {
  STANDARD_MILEAGE_CASH_ROW: 'Standard mileage is calculated from logged miles. Categorize actual payments as vehicle costs or travel, as appropriate.',
  MIXED_MILEAGE_AND_ACTUAL_AUTO: 'Review the mileage method and actual costs for this vehicle and year. Parking and tolls are not included in this warning.',
  LEASE_IN_LOAN_PRINCIPAL: 'This memo mentions a lease. Confirm whether this is actually debt principal before assigning that role.',
  DEPOSIT_IN_RENT: 'Confirm whether this receipt includes a refundable deposit; refundable deposits are liabilities.',
  RENT_IN_DEPOSIT: 'This deposit memo mentions rent or a month. Check whether part of the receipt represents rent.',
  DEPOSIT_EQUALS_RENT_MULTIPLE: 'The deposit matches one to three times the recorded or typical rent amount. Check the lease for advance rent.',
  NET_RENT_RECEIPT: 'Check whether the tenant paid an expense out of rent; report gross rent and the expense separately if substantiated.',
  PROPERTY_TAX_UNATTRIBUTED: 'Confirm the property for this tax payment.',
  PROPERTY_TAX_TIMING: 'Similar property tax payments fell in the same calendar year. Verify bill periods and tell the preparer.',
  MID_QUARTER_REQUIRED: 'More than 40% of the basis of non-real-property assets placed in service this year was placed in the fourth quarter; those assets may be required to use the mid-quarter convention. Recommended schedule — preparer’s Form 4562 governs.',
}

/** Canonical vehicle key for matching logged trips to warning rows. */
export function normalizeMileageVehicleKey(label: string): string {
  return label.trim().toLowerCase().replace(/\s+/g, ' ')
}

type Code = keyof typeof legacyMessages | 'CAPITAL_CANDIDATE' | keyof typeof guidance
export type TaxWarning = { code: Code; severity: 'warning' | 'info'; transactionIds: string[]; totalCents: number; currency: string; message: string; deepLink: string }
const month = /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i

export type MidQuarterWarningInput = {
  currency: string
  taxYear: number
  q4BasisCents: number
  totalNonRealBasisCents: number
}

export function evaluateWarnings(input: {
  rows: readonly WarningRow[]
  mileageCategoryIds?: ReadonlySet<string>
  mileageVehicleYears?: readonly { vehicleKey: string; year: string }[]
  /** Precomputed >40% Q4 test results (fixed-assets engine), one per currency. */
  midQuarter?: readonly MidQuarterWarningInput[]
}): TaxWarning[] {
  const warnings: TaxWarning[] = []
  function emit(code: Code, rows: WarningRow[], message: string) {
    const transactionIds = [...new Set(rows.map(row => row.transactionId))].sort()
    warnings.push({ code, severity: code === 'PROPERTY_TAX_TIMING' ? 'info' : 'warning', transactionIds,
      totalCents: rows.reduce((sum, row) => sum + row.amountCents, 0), currency: rows[0].currency, message,
      deepLink: `/transactions?dateFrom=${encodeURIComponent(rows[0].date)}&dateTo=${encodeURIComponent(rows[0].date)}` })
  }
  const taxGroups = new Map<string, WarningRow[]>()
  const actualVehicle = new Map<string, WarningRow[]>()
  const mileageVehicle = new Set(input.mileageVehicleYears?.map(({ vehicleKey, year }) => JSON.stringify([vehicleKey, year])))
  const timingRows = new Map<string, Map<string, WarningRow>>()
  function append(map: Map<string, WarningRow[]>, key: string, row: WarningRow) {
    const group = map.get(key)
    if (group) group.push(row)
    else map.set(key, [row])
  }

  for (const row of input.rows) {
    const { category, amountCents, description } = row
    if (!category || !amountCents) continue
    const year = row.date.slice(0, 4)
    const { name, groupName, groupTaxType, statementRole } = category
    const vehicle = row.vehicleKey ? JSON.stringify([row.vehicleKey, year]) : null
    const plTyped = groupTaxType === 'income' || groupTaxType === 'expense'
    const warn = (code: keyof typeof guidance) => emit(code, [row], guidance[code])
    const bucket = row.classifiedBucket ?? (row.personalProject || row.matchedMovement || statementRole ? undefined :
      groupTaxType === 'income' ? 'REVENUE' : groupTaxType === 'expense' ? 'EXPENSE' : undefined)
    for (const { code, message } of statementWarningRules({ description, amountCents, categoryName: name, groupName,
      bucket, plTyped, matchedMovement: row.matchedMovement, personalProject: row.personalProject })) emit(code, [row], message)

    if (amountCents > 0 && isRentCategory(category)) {
      if (/\b(?:security\s*deposit|sec\.?\s*dep)\b/i.test(description)) warn('DEPOSIT_IN_RENT')
      if (/\b(?:minus|less|deduct\w*)\b|(?:^|\s)-\s?\$?\d/i.test(description)) warn('NET_RENT_RECEIPT')
    }
    if (amountCents > 0 && isDepositHeldCategory(category)) {
      if (/\brent\b/i.test(description) || month.test(description)) warn('RENT_IN_DEPOSIT')
      const rent = row.monthlyRentCents
      if (rent && rent > 0 && [rent, rent * 2, rent * 3].includes(amountCents)) warn('DEPOSIT_EQUALS_RENT_MULTIPLE')
    }
    if ((statementRole === 'LOAN_PRINCIPAL' || row.pendingRole === 'LOAN_PRINCIPAL') && /\blease\b/i.test(description)) warn('LEASE_IN_LOAN_PRINCIPAL')
    if (amountCents >= 0) continue
    if (input.mileageCategoryIds?.has(category.id) || /standard\s*(?:mileage|rate)/i.test(name) || /mileage\s*\(standard rate\)/i.test(name)) {
      warn('STANDARD_MILEAGE_CASH_ROW')
      if (vehicle) mileageVehicle.add(vehicle)
    } else if (groupTaxType === 'expense' && /^auto\s*(?:&|and)\s*travel$/i.test(groupName.trim()) &&
      /\b(?:insurance|fuel|gas|repair\w*|maintenance|lease)\b/i.test(name) && !/\b(?:parking|tolls?)\b/i.test(name)) {
      // Ledger rows carry no vehicle field, so vehicle-less actual-auto rows
      // collect under a per-year wildcard: they warn when any mileage was
      // logged that year (the service layer names the vehicle/amounts).
      append(actualVehicle, vehicle ?? JSON.stringify(['', year]), row)
    }
    if (groupTaxType === 'expense' && /\bproperty\s+tax(?:es)?\b/i.test(`${name} ${groupName}`)) {
      if (!isScheduleUnit(row.project)) warn('PROPERTY_TAX_UNATTRIBUTED')
      if (isScheduleUnit(row.project) && row.project) append(taxGroups, JSON.stringify([year, row.currency, 'project', row.project.id]), row)
      if (row.payeeId) append(taxGroups, JSON.stringify([year, row.currency, 'payee', row.payeeId]), row)
    }
  }

  const mileageYears = new Set((input.mileageVehicleYears ?? []).map(({ year }) => year))
  for (const [vehicle, rows] of actualVehicle) {
    const [vehicleKey, year] = JSON.parse(vehicle) as [string, string]
    const hit = vehicleKey ? mileageVehicle.has(vehicle) : mileageYears.has(year)
    if (hit) for (const row of rows) emit('MIXED_MILEAGE_AND_ACTUAL_AUTO', [row], guidance.MIXED_MILEAGE_AND_ACTUAL_AUTO)
  }
  for (const midQuarter of input.midQuarter ?? []) {
    warnings.push({
      code: 'MID_QUARTER_REQUIRED', severity: 'warning', transactionIds: [],
      totalCents: midQuarter.q4BasisCents, currency: midQuarter.currency,
      message: `${guidance.MID_QUARTER_REQUIRED} (Q4 basis $${(midQuarter.q4BasisCents / 100).toFixed(2)} of $${(midQuarter.totalNonRealBasisCents / 100).toFixed(2)} non-real-property basis placed in ${midQuarter.taxYear}.)`,
      deepLink: '/fixed-assets',
    })
  }
  for (const [key, rows] of taxGroups) {
    if (rows.length < 2) continue
    const [year, currency, kind] = JSON.parse(key) as [string, string, 'project' | 'payee', string]
    const timingKey = JSON.stringify([year, currency])
    const participants = timingRows.get(timingKey) ?? new Map<string, WarningRow>()
    timingRows.set(timingKey, participants)
    if (kind === 'project') {
      for (const row of rows) participants.set(row.transactionId, row)
      continue
    }
    const sorted = [...rows].sort((a, b) => Math.abs(a.amountCents) - Math.abs(b.amountCents) || a.transactionId.localeCompare(b.transactionId))
    // A qualifying pair implies each participant has a qualifying nearest neighbor.
    for (let i = 1; i < sorted.length; i++) {
      const [first, second] = [sorted[i - 1], sorted[i]]
      if (Math.abs(second.amountCents - first.amountCents) * 100 > Math.abs(first.amountCents)) continue
      participants.set(first.transactionId, first)
      participants.set(second.transactionId, second)
    }
  }
  for (const rows of timingRows.values()) {
    if (rows.size) emit('PROPERTY_TAX_TIMING', [...rows.values()].sort((a, b) => a.date.localeCompare(b.date) || a.transactionId.localeCompare(b.transactionId)), guidance.PROPERTY_TAX_TIMING)
  }
  return warnings.sort((a, b) => a.code.localeCompare(b.code) || a.transactionIds.join().localeCompare(b.transactionIds.join()))
}
