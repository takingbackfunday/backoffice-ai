import type { Prisma } from '@/generated/prisma/client'
import { suggestedRoleFor } from '@/lib/financial-statements/role-suggestions'
import { groupBy } from '@/lib/group-by'
import { centsFromDecimal } from '@/lib/tax-close/types'
import { isPersonal, isScheduleUnit } from '@/lib/workspaces/accounting-role'
import { evaluateWarnings, isDepositHeldCategory, isRentCategory } from './registry'
import { groupTaxWarnings, type GroupedTaxWarning } from './group'
import { withAppUrl } from '@/lib/mcp/app-url'
import type { z } from 'zod/v4'
import type { groupedScopedTaxWarningsOutput, scopedTaxWarningsOutput } from './contracts'

const ROW_CAP = 20_000
export class WarningScanError extends Error {}

/** The caller supplies an owned close's account scope, or an owner-wide year. */
export async function loadWarningRows(db: Prisma.TransactionClient, userId: string, year: number, accountIds?: string[], through?: Date) {
  const start = new Date(Date.UTC(year, 0, 1))
  const end = new Date(Date.UTC(year + 1, 0, 1))
  const rows = await db.transaction.findMany({
    where: { account: { userId }, ...(accountIds && { accountId: { in: accountIds } }), date: {
      gte: start, lt: through ? new Date(Math.min(end.getTime(), through.getTime() + 86_400_000)) : end,
    } },
    select: { id: true, accountId: true, date: true, updatedAt: true, amount: true, description: true, workspaceId: true, splitRevision: true,
      account: { select: { currency: true } }, workspace: { select: { id: true, userId: true, type: true, accountingRole: true } },
      payee: { select: { id: true, userId: true } }, categoryRef: { select: { id: true, userId: true, name: true, statementRole: true,
        group: { select: { userId: true, name: true, taxType: true } } } } },
    take: ROW_CAP + 1, orderBy: { id: 'asc' },
  })
  if (rows.length > ROW_CAP) throw new WarningScanError('This period exceeds the supported review size; no partial results were returned.')
  const ids = rows.map(row => row.id)
  const matched = new Set<string>()
  // Bounded lists stay below PostgreSQL's bind-parameter limit.
  for (let offset = 0; offset < ids.length; offset += 4_000) {
    const batch = ids.slice(offset, offset + 4_000)
    const movements = await db.movementMatch.findMany({
      where: { userId, close: { userId }, OR: [{ fromTransactionId: { in: batch } }, { toTransactionId: { in: batch } }] },
      select: { fromTransactionId: true, toTransactionId: true }, take: ROW_CAP + 1,
    })
    if (movements.length > ROW_CAP) throw new WarningScanError('This period has too many movement matches to review without truncation.')
    for (const row of movements) { matched.add(row.fromTransactionId); matched.add(row.toTransactionId) }
  }
  const inputs = rows.map(row => {
    const cat = row.categoryRef?.userId === userId && row.categoryRef.group.userId === userId ? row.categoryRef : null
    const project = row.workspace?.userId === userId ? row.workspace : undefined
    return { transactionId: row.id, accountId: row.accountId, date: row.date.toISOString().slice(0, 10), updatedAt: row.updatedAt.toISOString(),
      amountCents: centsFromDecimal(row.amount), currency: row.account.currency, description: row.description, workspaceId: row.workspaceId,
      splitRevision: row.splitRevision,
      project, personalProject: isPersonal(project), matchedMovement: matched.has(row.id),
      payeeId: row.payee?.userId === userId ? row.payee.id : null,
      category: cat ? { id: cat.id, name: cat.name, groupName: cat.group.name, groupTaxType: cat.group.taxType, statementRole: cat.statementRole } : null,
      pendingRole: cat && !cat.statementRole ? suggestedRoleFor(cat.name) ?? undefined : undefined,
    }
  })
  const rentalCounts = new Map<string, Map<number, number>>()
  const rentalKey = (row: typeof inputs[number]) => JSON.stringify([row.workspaceId, row.currency])
  for (const row of inputs) {
    if (row.amountCents <= 0 || !isScheduleUnit(row.project) || row.matchedMovement || !isRentCategory(row.category) ||
      /\b(?:interest|deposit|minus|less)\b/i.test(row.description)) continue
    const key = rentalKey(row)
    const counts = rentalCounts.get(key) ?? new Map<number, number>()
    counts.set(row.amountCents, (counts.get(row.amountCents) ?? 0) + 1)
    rentalCounts.set(key, counts)
  }
  const commonRent = new Map<string, number>()
  for (const [key, counts] of rentalCounts) {
    const [first, second] = [...counts.entries()].sort((a, b) => b[1] - a[1])
    if (first[1] >= 2 && first[1] !== second?.[1]) commonRent.set(key, first[0])
  }
  const depositProjects = [...new Set(inputs.flatMap(row => row.amountCents > 0 && isScheduleUnit(row.project) &&
    row.project && isDepositHeldCategory(row.category) ? [row.project.id] : []))]
  const leases = depositProjects.length ? await db.lease.findMany({
    where: { tenant: { userId }, unit: { propertyProfile: { workspaceId: { in: depositProjects }, workspace: { userId } } },
      status: { not: 'DRAFT' }, startDate: { lt: end }, endDate: { gte: start } },
    select: { currency: true, startDate: true, endDate: true, monthlyRent: true,
      unit: { select: { propertyProfile: { select: { workspaceId: true } } } } }, take: ROW_CAP + 1,
  }) : []
  if (leases.length > ROW_CAP) throw new WarningScanError('This period has too many leases to check deposit amounts without truncation.')
  const byPropertyCurrency = groupBy(leases, lease => JSON.stringify([lease.unit.propertyProfile.workspaceId, lease.currency]))
  return inputs.map(row => {
    if (row.amountCents <= 0 || !isDepositHeldCategory(row.category)) return row
    const key = rentalKey(row)
    const amounts = new Set((byPropertyCurrency.get(key) ?? []).filter(lease =>
      lease.startDate.toISOString().slice(0, 10) <= row.date && row.date <= lease.endDate.toISOString().slice(0, 10))
      .map(lease => centsFromDecimal(lease.monthlyRent)).filter(amount => amount > 0))
    // Multiple different lease rents are ambiguous, not evidence for choosing one.
    return { ...row, monthlyRentCents: amounts.size === 1 ? [...amounts][0] : amounts.size === 0 ? commonRent.get(key) : null }
  })
}

const LEGACY = new Set(['INTEREST_AS_RENT', 'CAPITAL_CANDIDATE', 'PERSONAL_PROJECT_PL', 'MATCHED_MOVEMENT_ON_PL'])

export async function loadScopedTaxWarnings(db: Prisma.TransactionClient, userId: string, year: number, accountIds: string[],
  options: { through?: Date; omitLegacy?: boolean } = {}): Promise<z.output<typeof scopedTaxWarningsOutput>> {
  try {
    const rows = await loadWarningRows(db, userId, year, accountIds, options.through)
    const findings = evaluateWarnings({ rows }).filter(warning => !options.omitLegacy || !LEGACY.has(warning.code))
    return { warningCount: findings.length, warnings: findings.slice(0, 50).map(warning => ({ ...warning,
      transactionCount: warning.transactionIds.length, transactionIds: warning.transactionIds.slice(0, 20) })) }
  } catch (error) {
    if (!(error instanceof WarningScanError)) throw error
    return { warningCount: 0, warnings: [], unavailable: error.message }
  }
}

function withGroupAppUrl(group: GroupedTaxWarning) {
  const appUrl = withAppUrl(group.deepLink)
  return appUrl ? { ...group, appUrl } : group
}

export async function loadGroupedScopedTaxWarnings(db: Prisma.TransactionClient, userId: string, year: number, accountIds: string[],
  options: { through?: Date; omitLegacy?: boolean; limit?: number } = {}): Promise<z.output<typeof groupedScopedTaxWarningsOutput>> {
  try {
    const rows = await loadWarningRows(db, userId, year, accountIds, options.through)
    const findings = evaluateWarnings({ rows }).filter(warning => !options.omitLegacy || !LEGACY.has(warning.code))
    const groups = groupTaxWarnings(findings)
    return {
      warningCount: findings.length,
      groupCount: groups.length,
      groups: groups.slice(0, options.limit ?? 15).map(withGroupAppUrl),
      deMinimisGroupCount: groups.filter(group => group.materiality === 'DE_MINIMIS').length,
    }
  } catch (error) {
    if (!(error instanceof WarningScanError)) throw error
    return { warningCount: 0, groupCount: 0, groups: [], deMinimisGroupCount: 0, unavailable: error.message }
  }
}

export async function listTaxWarnings(userId: string,
  { year, limit, offset, grouped, code }: { year: number; limit: number; offset: number; grouped?: boolean; code?: string }) {
  const { prisma } = await import('@/lib/prisma')
  const rows = await prisma.$transaction(tx => loadWarningRows(tx, userId, year), { isolationLevel: 'RepeatableRead', timeout: 15_000 })
  const allWarnings = evaluateWarnings({ rows })
  const warnings = code ? allWarnings.filter(warning => warning.code === code) : allWarnings
  if (grouped) {
    const groups = groupTaxWarnings(warnings)
    const page = groups.slice(offset, offset + limit).map(withGroupAppUrl)
    return { year, warningCount: warnings.length, groupCount: groups.length, groups: page,
      nextOffset: offset + limit < groups.length ? offset + limit : null }
  }
  const page = warnings.slice(offset, offset + limit).map(warning => {
    const appUrl = withAppUrl(warning.deepLink)
    return { ...warning, ...(appUrl ? { appUrl } : {}),
      transactionCount: warning.transactionIds.length, transactionIds: warning.transactionIds.slice(0, 100) }
  })
  return { year, warningCount: warnings.length, warnings: page, nextOffset: offset + limit < warnings.length ? offset + limit : null }
}
