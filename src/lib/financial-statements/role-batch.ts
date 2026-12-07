import { z } from 'zod/v4'
import type { Prisma, PrismaClient } from '@/generated/prisma/client'
import { id } from '@/lib/mcp/finance-scope'
import { evaluateWarnings, type WarningRow } from '@/lib/tax-warnings/registry'
import { loadWarningRows, WarningScanError } from '@/lib/tax-warnings/service'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'
import { financialStatementsEnabled } from './config'
import { FinancialStatementsError } from './errors'
import { loadStatementInputs } from './load'
import { buildStatementsPreview, type StatementsEngineInput } from './preview'
import { suggestedRoleFor, suggestStatementRoles, type RoleSuggestion } from './role-suggestions'
import { STATEMENT_ROLES, centsToString, sumCents } from './types'
import { acquirePeriodLockGate } from '@/lib/period-locks/guard'
import { isSerializationConflict } from '@/lib/db-conflicts'

export const roleBatchPreviewInput = z.strictObject({ setId: id })
export const roleBatchApplyInput = z.array(z.strictObject({ categoryId: id, statementRole: z.enum(STATEMENT_ROLES),
  expectedUpdatedAt: z.iso.datetime({ precision: 3 }), expectedLockedRowCount: z.number().int().nonnegative().optional(),
})).min(1).max(50).refine(entries => new Set(entries.map(entry => entry.categoryId)).size === entries.length, 'Select distinct categories.')

export const roleBatchPreviewOutput = z.strictObject({
  setId: id, currency: z.string(), lockedThroughDate: z.string().nullable(),
  suggestions: z.array(z.strictObject({ categoryId: id, categoryName: z.string(), suggestedRole: z.enum(STATEMENT_ROLES),
    rowCount: z.number().int(), amount: z.string(), expectedUpdatedAt: z.string(), lockedRowCount: z.number().int(),
    projectedNetIncomeChange: z.string(), projectedTransferResidual: z.string().nullable(), projectedDebtDifference: z.string().nullable(),
    noDebtBalances: z.boolean(), projectedDepositMismatch: z.boolean().nullable(), leaseRowCount: z.number().int(),
    leaseAmount: z.string(), depositWarnings: z.array(z.strictObject({ code: z.string(), transactionCount: z.number().int(), amount: z.string() })),
  })),
})

type Db = Pick<PrismaClient, '$transaction'>
const notFound = () => new FinancialStatementsError('Record not found.', 404)
const stale = () => new FinancialStatementsError('A category or locked-period impact changed. Preview again before applying.', 409, 'STALE_ROLE_BATCH')

function checkEnabled(userId: string) {
  if (!closeVelocityEnabled() || !financialStatementsEnabled(userId)) throw notFound()
}

async function lockedImpact(tx: Prisma.TransactionClient, userId: string, categoryIds: string[]) {
  const lock = await tx.periodLock.findUnique({ where: { userId }, select: { lockedThroughDate: true } })
  if (!lock || !categoryIds.length) return { through: lock?.lockedThroughDate.toISOString().slice(0, 10) ?? null, counts: new Map<string | null, number>() }
  const before = new Date(lock.lockedThroughDate.getTime() + 86_400_000)
  // Ledger lines, not transactions: split lines carry their own categories.
  const [rows, splitRows] = await Promise.all([
    tx.transaction.groupBy({ by: ['categoryId'], _count: { _all: true },
      where: { account: { userId }, categoryId: { in: categoryIds }, date: { lt: before } } }),
    tx.transactionSplit.groupBy({ by: ['categoryId'], _count: { _all: true },
      where: { userId, categoryId: { in: categoryIds }, transaction: { date: { lt: before } } } }),
  ])
  const counts = new Map<string | null, number>(rows.map(row => [row.categoryId, row._count._all]))
  for (const row of splitRows) counts.set(row.categoryId, (counts.get(row.categoryId) ?? 0) + row._count._all)
  return { through: lock.lockedThroughDate.toISOString().slice(0, 10), counts }
}

/** Each projection changes only the proposed category. Allocation and movement precedence is unchanged. */
export function projectRoleImpact(engine: StatementsEngineInput, baseline: ReturnType<typeof buildStatementsPreview>,
  suggestion: RoleSuggestion, warningRows: readonly WarningRow[]) {
  const role = suggestion.suggestedRole
  const rows = engine.rows.map(row => row.category?.id === suggestion.categoryId
    ? { ...row, category: { ...row.category, statementRole: role } } : row)
  const projection = buildStatementsPreview({ ...engine, rows })
  const leases = role === 'LOAN_PRINCIPAL' ? rows.filter(row => row.category?.id === suggestion.categoryId && /\blease\b/i.test(row.description)) : []
  const depositRole = role === 'DEPOSIT_HELD' || role === 'DEPOSIT_RETURNED'
  const depositWarnings = depositRole ? evaluateWarnings({ rows: warningRows.flatMap(row => row.category?.id === suggestion.categoryId ?
    [{ ...row, category: { ...row.category, statementRole: role } }] : []) })
    .filter(warning => warning.code === 'RENT_IN_DEPOSIT' || warning.code === 'DEPOSIT_EQUALS_RENT_MULTIPLE')
    .map(warning => ({ code: warning.code, transactionCount: warning.transactionIds.length, amount: centsToString(warning.totalCents) })) : []
  return {
    projectedNetIncomeChange: centsToString(projection.incomeStatement.netIncomeCents - baseline.incomeStatement.netIncomeCents),
    projectedTransferResidual: role === 'TRANSFER' || role === 'CARD_PAYMENT'
      ? centsToString(projection.balanceSheet.attribution.transfersCents) : null,
    projectedDebtDifference: role === 'LOAN_PRINCIPAL' ? centsToString(projection.balanceSheet.attribution.debtCents) : null,
    noDebtBalances: role === 'LOAN_PRINCIPAL' && !engine.debts.some(debt => debt.balances.some(balance => balance.date <= engine.scope.asOfDate)),
    projectedDepositMismatch: depositRole ? projection.balanceSheet.warnings.includes('DEPOSIT_MISMATCH') : null,
    leaseRowCount: leases.length, leaseAmount: centsToString(sumCents(leases.map(row => row.amountCents))), depositWarnings,
  }
}

export function statementRoleBatches(db: Db) {
  async function preview(userId: string, { setId }: z.output<typeof roleBatchPreviewInput>): Promise<z.output<typeof roleBatchPreviewOutput>> {
    checkEnabled(userId)
    return db.$transaction(async tx => {
      const set = await tx.financialStatementSet.findFirst({ where: { id: setId, userId } })
      if (!set) throw notFound()
      const { engine, categories } = await loadStatementInputs(tx, userId, set)
      const suggestions = suggestStatementRoles(categories, engine.rows.map(row => ({ categoryId: row.category?.id ?? null, amountCents: row.amountCents })))
      const ids = suggestions.map(item => item.categoryId)
      const [freshCategories, lock, warningRows] = await Promise.all([
        tx.category.findMany({ where: { userId, id: { in: ids } }, select: { id: true, updatedAt: true } }),
        lockedImpact(tx, userId, ids),
        suggestions.some(item => ['DEPOSIT_HELD', 'DEPOSIT_RETURNED'].includes(item.suggestedRole)) ?
          loadWarningRows(tx, userId, set.fiscalYear, set.accountIds, set.asOfDate).catch(error => {
            if (error instanceof WarningScanError) throw new FinancialStatementsError(error.message, 400)
            throw error
          }) : [],
      ])
      const timestamps = new Map(freshCategories.map(category => [category.id, category.updatedAt.toISOString()]))
      const baseline = buildStatementsPreview(engine)
      return { setId, currency: set.currency, lockedThroughDate: lock.through, suggestions: suggestions.map(({ amountCents, ...suggestion }) => ({
        ...suggestion, amount: centsToString(amountCents), expectedUpdatedAt: timestamps.get(suggestion.categoryId)!,
        lockedRowCount: lock.counts.get(suggestion.categoryId) ?? 0,
        ...projectRoleImpact(engine, baseline, { ...suggestion, amountCents }, warningRows),
      })) }
    }, { isolationLevel: 'RepeatableRead', timeout: 20_000 })
  }

  async function apply(userId: string, input: z.input<typeof roleBatchApplyInput>) {
    checkEnabled(userId)
    const parsed = roleBatchApplyInput.safeParse(input)
    if (!parsed.success) throw new FinancialStatementsError('Provide 1–50 distinct reviewed categories.', 400)
    const changes = [...parsed.data].sort((a, b) => a.categoryId.localeCompare(b.categoryId))
    const ids = changes.map(item => item.categoryId)
    try {
      return await db.$transaction(async tx => {
        await acquirePeriodLockGate(tx, userId, false)
        const categories = await tx.category.findMany({ where: { userId, group: { userId }, id: { in: ids } },
          select: { id: true, name: true, statementRole: true, updatedAt: true } })
        if (categories.length !== changes.length) throw notFound()
        const byId = new Map(categories.map(category => [category.id, category]))
        const { counts } = await lockedImpact(tx, userId, ids)
        for (const change of changes) {
          const category = byId.get(change.categoryId)!
          if (category.statementRole || suggestedRoleFor(category.name) !== change.statementRole ||
            (counts.get(category.id) ?? 0) !== (change.expectedLockedRowCount ?? 0) || category.updatedAt.toISOString() !== change.expectedUpdatedAt) throw stale()
          const updated = await tx.category.updateMany({ where: { id: category.id, userId, updatedAt: category.updatedAt, statementRole: null },
            data: { statementRole: change.statementRole, updatedAt: new Date(Math.max(Date.now(), category.updatedAt.getTime() + 1)) } })
          if (updated.count !== 1) throw stale()
        }
        return { appliedCount: changes.length }
      }, { isolationLevel: 'Serializable' })
    } catch (error) {
      if (isSerializationConflict(error)) throw stale()
      throw error
    }
  }
  return { preview, apply }
}
