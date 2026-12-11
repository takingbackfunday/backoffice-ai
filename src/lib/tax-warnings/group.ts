import type { TaxWarning } from './registry'

export type WarningMateriality = 'HIGH' | 'MEDIUM' | 'DE_MINIMIS'

export function materialityForCents(totalCents: number): WarningMateriality {
  const abs = Math.abs(totalCents)
  if (abs >= 100_000) return 'HIGH'
  if (abs >= 5_000) return 'MEDIUM'
  return 'DE_MINIMIS'
}

export type GroupedTaxWarning = {
  code: TaxWarning['code']
  severity: TaxWarning['severity']
  materiality: WarningMateriality
  totalCents: number
  currency: string
  message: string
  deepLink: string
  transactionCount: number
  sampleTransactionIds: string[]
  hasMoreTransactions: boolean
}

export function groupTaxWarnings(warnings: readonly TaxWarning[]): GroupedTaxWarning[] {
  const groups = new Map<string, GroupedTaxWarning & { transactionIdSet: Set<string> }>()
  for (const warning of warnings) {
    const key = JSON.stringify([warning.code, warning.currency])
    const existing = groups.get(key)
    if (existing) {
      existing.totalCents += warning.totalCents
      for (const id of warning.transactionIds) existing.transactionIdSet.add(id)
    } else {
      groups.set(key, {
        code: warning.code,
        severity: warning.severity,
        materiality: 'DE_MINIMIS',
        totalCents: warning.totalCents,
        currency: warning.currency,
        message: warning.message,
        deepLink: warning.deepLink,
        transactionCount: 0,
        sampleTransactionIds: [],
        hasMoreTransactions: false,
        transactionIdSet: new Set(warning.transactionIds),
      })
    }
  }
  const result = [...groups.values()].map(group => {
    const transactionIds = [...group.transactionIdSet].sort()
    return {
      code: group.code,
      severity: group.severity,
      materiality: materialityForCents(group.totalCents),
      totalCents: group.totalCents,
      currency: group.currency,
      message: group.message,
      deepLink: group.deepLink,
      transactionCount: transactionIds.length,
      sampleTransactionIds: transactionIds.slice(0, 10),
      hasMoreTransactions: transactionIds.length > 10,
    }
  })
  return result.sort((a, b) =>
    Math.abs(b.totalCents) - Math.abs(a.totalCents) ||
    a.code.localeCompare(b.code) || a.currency.localeCompare(b.currency))
}
