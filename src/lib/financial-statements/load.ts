/**
 * Owner-scoped Prisma loader for the statement engine (SDD §3.1, §4).
 *
 * Everything the pure core needs comes from here, and nothing else does: the
 * service, app routes and MCP tools all build previews through
 * `loadStatementInputs` so they can never disagree. All queries are scoped by
 * `userId`: a foreign or missing row simply never appears.
 *
 * Windows:
 *   - `rows` (classification + P&L) = `[fiscalYear-01-01, asOfDate]`.
 *   - `balanceRows` (anchor rolling + roll-forward) = the wider window
 *     `[min(anchorDate, O), max(anchorDate, D)]`.
 * The 20,000-row cap on the period is a hard error, never a truncation.
 */

import type { Prisma } from '@/generated/prisma/client'
import { resolveLedgerCategory } from '@/lib/mcp/finance-data'
import { scheduleUnitWhere } from '@/lib/workspaces/accounting-role'
import { getUserBusinessType } from '@/lib/business-type'
import { isBusiness } from '@/lib/assignments'
import { isStaleDerivedAllocation, STALE_ALLOCATION_REASON } from '@/lib/tax-close/allocation-staleness'
import { loadDepositEvents } from '@/lib/deposits/service'
import { invalidDepositTransfers, rollDepositForward } from '@/lib/deposits/rollforward'
import { groupBy } from '@/lib/group-by'
import { TaxCloseServiceError } from '@/lib/tax-close/service'
import { ledgerLineId, orderSplitLines } from '@/lib/ledger/ledger-lines'
import { anchorsFromStatementPeriods } from './balances'
import { FinancialStatementsError } from './errors'
import {
  AccountAnchorInput, AccountInfo, AllocationPortionInput, BalanceItemInput, CategoryGroupInfo,
  CategoryInfo, ComparativeId, COMPARATIVE_IDS, DebtInput, DebtKind, DebtStatus, EscrowAnchorInput, EscrowEntryInput, FixedAssetInput, LeaseInput,
  MovementMatchInput, PropertyInput, StatementRole, StatementPeriodInput, StatementRowInput, WaiverInput,
} from './types'
import type { EscrowEntryKind } from '@/lib/debts/escrow'
import { centsFromDecimal } from './types'
import type { StatementsEngineInput } from './preview'
import { priorPeriodRanges } from './comparative-pnl'

export const ROW_CAP = 20_000
const FETCH_CAP = 60_000
const CHUNK = 4_000

export type LoadedStatements = {
  engine: StatementsEngineInput
  /** Owned categories, for assisted role suggestions (never auto-applied). */
  categories: CategoryInfo[]
  /** Stale or inconsistent data the loader refused to use. */
  notes: string[]
}

const iso = (date: Date): string => date.toISOString().slice(0, 10)
const utc = (date: string): Date => new Date(`${date}T00:00:00Z`)
const safeDay = (date: Date | null | undefined): string | null => (date ? iso(date) : null)

type SetRecord = {
  id: string
  entityName: string
  basis: string
  fiscalYear: number
  asOfDate: Date
  currency: string
  accountIds: string[]
  personalProjectIds: string[]
  comparatives: string[]
  includeDepreciation: boolean
  waivers: Prisma.JsonValue
}

export function parseWaivers(value: Prisma.JsonValue): WaiverInput[] {
  if (!Array.isArray(value)) return []
  return value.flatMap(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
    const record = entry as Record<string, unknown>
    if (typeof record.code !== 'string' || typeof record.subjectKey !== 'string' || typeof record.explanation !== 'string') return []
    return [{
      code: record.code as WaiverInput['code'],
      subjectKey: record.subjectKey,
      explanation: record.explanation,
      byUserId: typeof record.byUserId === 'string' ? record.byUserId : '',
      at: typeof record.at === 'string' ? record.at : '',
    }]
  })
}

async function findInChunks<T>(ids: string[], load: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const results: T[] = []
  for (let index = 0; index < ids.length; index += CHUNK) {
    results.push(...await load(ids.slice(index, index + CHUNK)))
  }
  return results
}

const TAX_TYPES = new Set(['income', 'expense', 'non_deductible'])
const toTaxType = (value: string | null): 'income' | 'expense' | 'non_deductible' | null =>
  value && TAX_TYPES.has(value) ? value as 'income' | 'expense' | 'non_deductible' : null

const DEBT_KINDS = new Set(['MORTGAGE', 'HELOC', 'TERM_LOAN', 'LINE_OF_CREDIT', 'VEHICLE', 'EQUIPMENT', 'OWNER_LOAN', 'OTHER'])
const DEBT_STATUSES = new Set(['CURRENT', 'PAST_DUE', 'PAID_OFF'])

export async function loadStatementInputs(db: Prisma.TransactionClient, userId: string, set: SetRecord): Promise<LoadedStatements> {
  const accountIds = [...new Set(set.accountIds)]
  const asOf = iso(set.asOfDate)
  const opening = `${set.fiscalYear - 1}-12-31`
  const periodFrom = `${set.fiscalYear}-01-01`
  const notes: string[] = []

  const [accountsRaw, groupsRaw, categoriesRaw] = await Promise.all([
    db.account.findMany({ where: { userId, id: { in: accountIds } }, select: { id: true, name: true, type: true, currency: true }, orderBy: { id: 'asc' } }),
    db.categoryGroup.findMany({ where: { userId }, select: { id: true, name: true, sortOrder: true, taxType: true, scheduleRef: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }),
    db.category.findMany({ where: { userId }, select: { id: true, name: true, groupId: true, statementRole: true }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }),
  ])
  if (accountsRaw.length !== accountIds.length) {
    throw new FinancialStatementsError('One or more in-scope accounts no longer exist. Update the set scope.', 409)
  }
  const accounts: AccountInfo[] = accountsRaw.map(account => ({
    id: account.id, name: account.name,
    kind: account.type === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'CASH',
    currency: account.currency,
  }))
  const groups: CategoryGroupInfo[] = groupsRaw.map(group => ({
    id: group.id, name: group.name, sortOrder: group.sortOrder, taxType: toTaxType(group.taxType), scheduleRef: group.scheduleRef,
  }))
  const categories: CategoryInfo[] = categoriesRaw.map(category => ({
    id: category.id, name: category.name, groupId: category.groupId, statementRole: (category.statementRole ?? null) as StatementRole | null,
  }))

  // Anchors: stored rows ∪ entered StatementPeriods, read through with no copying.
  const [storedAnchors, periodsRaw, debtsRaw, itemsRaw, propertiesRaw] = await Promise.all([
    db.accountBalanceAnchor.findMany({
      where: { userId, accountId: { in: accountIds } },
      select: { id: true, accountId: true, date: true, balance: true, source: true, evidence: true },
      orderBy: [{ accountId: 'asc' }, { date: 'asc' }, { id: 'asc' }],
    }),
    db.statementPeriod.findMany({
      where: { userId, accountId: { in: accountIds } },
      select: {
        accountId: true, period: true, openingBalance: true, closingBalance: true, statementActivity: true,
        status: true, sourceEvidence: true, _count: { select: { lines: true } },
      },
      orderBy: [{ accountId: 'asc' }, { period: 'asc' }],
    }),
    db.debt.findMany({
      where: { userId },
      select: {
        id: true, creditor: true, kind: true, projectId: true, currency: true, originalAmount: true,
        originationDate: true, interestRatePct: true, monthlyPayment: true, maturityDate: true, collateral: true,
        status: true, toBeRefinanced: true,
        balances: { select: { id: true, date: true, balance: true, evidence: true } },
      },
      orderBy: { id: 'asc' },
    }),
    db.balanceItem.findMany({
      where: { userId },
      select: { id: true, projectId: true, kind: true, label: true, date: true, amount: true, evidence: true },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    }),
    db.project.findMany({
      where: { userId, ...scheduleUnitWhere },
      select: { id: true, name: true, propertyProfile: { select: { purchasePrice: true, purchaseDate: true } } },
      orderBy: { id: 'asc' },
    }),
  ])

  const periods: StatementPeriodInput[] = periodsRaw.map(period => ({
    accountId: period.accountId,
    period: period.period,
    openingBalanceCents: centsFromDecimal(period.openingBalance),
    closingBalanceCents: centsFromDecimal(period.closingBalance),
    statementActivityCents: centsFromDecimal(period.statementActivity),
    status: period.status.toLowerCase() as StatementPeriodInput['status'],
    sourceEvidence: period.sourceEvidence,
    lineCount: period._count.lines,
  }))
  const anchors: AccountAnchorInput[] = [
    ...storedAnchors.map(anchor => ({
      id: anchor.id, accountId: anchor.accountId, date: iso(anchor.date), balanceCents: centsFromDecimal(anchor.balance),
      source: anchor.source, evidence: anchor.evidence,
    })),
    ...anchorsFromStatementPeriods(periods),
  ]

  const debts: DebtInput[] = debtsRaw.map(debt => ({
    id: debt.id,
    creditor: debt.creditor,
    kind: (DEBT_KINDS.has(debt.kind) ? debt.kind : 'OTHER') as DebtKind,
    workspaceId: debt.projectId,
    currency: debt.currency,
    originalAmountCents: debt.originalAmount === null ? null : centsFromDecimal(debt.originalAmount),
    originationDate: safeDay(debt.originationDate),
    interestRatePct: debt.interestRatePct === null ? null : Number(debt.interestRatePct),
    monthlyPaymentCents: debt.monthlyPayment === null ? null : centsFromDecimal(debt.monthlyPayment),
    maturityDate: safeDay(debt.maturityDate),
    collateral: debt.collateral,
    status: (DEBT_STATUSES.has(debt.status) ? debt.status : 'CURRENT') as DebtStatus,
    toBeRefinanced: debt.toBeRefinanced,
    balances: debt.balances.map(balance => ({
      id: balance.id, date: iso(balance.date), balanceCents: centsFromDecimal(balance.balance), evidence: balance.evidence,
    })),
  }))

  const balanceItems: BalanceItemInput[] = itemsRaw.map(item => ({
    id: item.id, workspaceId: item.projectId, kind: item.kind, label: item.label,
    date: iso(item.date), amountCents: centsFromDecimal(item.amount), evidence: item.evidence,
  }))

  const properties: PropertyInput[] = propertiesRaw.map(property => ({
    workspaceId: property.id,
    name: property.name,
    purchasePriceCents: property.propertyProfile?.purchasePrice != null ? centsFromDecimal(property.propertyProfile.purchasePrice) : null,
    purchaseDate: property.propertyProfile?.purchaseDate ? iso(property.propertyProfile.purchaseDate) : null,
  }))

  // Fixed-asset register (R2 single-source). Guarded like the tax-close
  // category lookup so narrower test doubles without the model read as an
  // empty register; scoped by userId like every other loader query.
  const fixedAssetsRaw = typeof db.fixedAsset?.findMany === 'function'
    ? await db.fixedAsset.findMany({
        where: { userId },
        select: {
          id: true, projectId: true, name: true, currency: true,
          placedInServiceDate: true, costBasis: true,
          priorAccumulatedDepreciation: true, priorAsOfDate: true,
          disposedDate: true, saleProceeds: true,
          depreciationEntries: {
            select: { id: true, month: true, amount: true, basis: true },
            orderBy: [{ month: 'asc' }, { id: 'asc' }],
          },
        },
        orderBy: { id: 'asc' },
      })
    : []
  const fixedAssets: FixedAssetInput[] = fixedAssetsRaw.map(asset => ({
    id: asset.id, workspaceId: asset.projectId, name: asset.name, currency: asset.currency,
    placedInServiceDate: iso(asset.placedInServiceDate),
    costBasisCents: centsFromDecimal(asset.costBasis),
    priorAccumulatedDepreciationCents: centsFromDecimal(asset.priorAccumulatedDepreciation),
    priorAsOfDate: safeDay(asset.priorAsOfDate),
    disposedDate: safeDay(asset.disposedDate),
    saleProceedsCents: asset.saleProceeds === null ? null : centsFromDecimal(asset.saleProceeds),
    depreciationEntries: asset.depreciationEntries.map(entry => ({
      id: entry.id, month: entry.month, amountCents: centsFromDecimal(entry.amount), basis: entry.basis,
    })),
  }))

  // PITI escrow reserve entries (R3). Guarded like the fixed-asset register
  // so narrower test doubles read as no escrow; no currency filter, mirroring
  // the BalanceItem/FixedAsset precedent.
  const escrowEntriesRaw = typeof db.escrowEntry?.findMany === 'function'
    ? await db.escrowEntry.findMany({
        where: { userId },
        select: { id: true, debtId: true, projectId: true, date: true, kind: true, amount: true },
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
      })
    : []
  const escrowEntries: EscrowEntryInput[] = escrowEntriesRaw.map(entry => ({
    id: entry.id, debtId: entry.debtId, workspaceId: entry.projectId,
    date: iso(entry.date), kind: entry.kind as EscrowEntryKind,
    amountCents: centsFromDecimal(entry.amount),
  }))

  // Servicer escrow balance anchors (ES-R4), guarded the same way.
  const escrowAnchorsRaw = typeof db.escrowBalanceAnchor?.findMany === 'function'
    ? await db.escrowBalanceAnchor.findMany({
        where: { userId },
        select: { id: true, debtId: true, date: true, balance: true },
        orderBy: [{ date: 'asc' }, { id: 'asc' }],
      })
    : []
  const escrowAnchors: EscrowAnchorInput[] = escrowAnchorsRaw.map(anchor => ({
    id: anchor.id, debtId: anchor.debtId,
    date: iso(anchor.date),
    balanceCents: centsFromDecimal(anchor.balance),
  }))

  const leasesRaw = await db.lease.findMany({
    where: { tenant: { userId }, unit: { propertyProfile: { project: { userId } } } },
    select: {
      id: true, status: true, startDate: true, endDate: true, securityDeposit: true, currency: true,
      unit: { select: { propertyProfile: { select: { projectId: true } } } },
    },
    orderBy: { id: 'asc' },
  })
  const depositRecords = await loadDepositEvents(db, userId).catch(error => {
    if (error instanceof TaxCloseServiceError) throw new FinancialStatementsError(error.message, error.status)
    throw error
  })
  // A tenant liability belongs to the lease, not the bank that received the cash.
  // Keep its lifecycle together for the current and comparative P&Ls and both balance dates.
  const business = isBusiness(await getUserBusinessType(userId, db))
  const excludedProjects = new Set(business ? (await db.project.findMany({
    where: { userId, accountingRole: 'PERSONAL' }, select: { id: true }, orderBy: { id: 'asc' },
  })).map(p => p.id) : set.personalProjectIds)
  if (set.personalProjectIds.some(id => !excludedProjects.has(id)) || [...excludedProjects].some(id => !set.personalProjectIds.includes(id))) {
    notes.push('Review the saved personal exclusions: they differ from current accounting roles. This preview uses the current roles.')
  }
  const scopedLeases = leasesRaw.filter(lease => !excludedProjects.has(lease.unit.propertyProfile.projectId))
  const scopedLeaseIds = new Set(scopedLeases.map(lease => lease.id))
  const scopedDeposits = depositRecords.filter(event => scopedLeaseIds.has(event.leaseId))
  const depositEvents = scopedDeposits.filter(event => event.currency === set.currency)
  const trackedLeases = new Set(depositRecords.map(event => event.leaseId))
  const usedLeases = new Set(depositEvents.map(event => event.leaseId))
  const invalidDepositEvidence = scopedDeposits.some(event => event.date <= asOf && (!event.cashValid || !event.propertyValid || event.currency !== set.currency)) ||
    invalidDepositTransfers(depositRecords).some(event => event.date <= asOf && usedLeases.has(event.leaseId)) ||
    [...groupBy(depositEvents, event => event.leaseId).values()].some(events => rollDepositForward(events, periodFrom, asOf).negativeDays.length > 0)
  const leases: LeaseInput[] = scopedLeases.filter(lease =>
    lease.currency === set.currency && (!trackedLeases.has(lease.id) || usedLeases.has(lease.id)),
  ).map(lease => ({
    id: lease.id,
    workspaceId: lease.unit.propertyProfile.projectId,
    startDate: iso(lease.startDate),
    endDate: safeDay(lease.endDate),
    status: lease.status,
    securityDepositCents: lease.securityDeposit === null ? 0 : centsFromDecimal(lease.securityDeposit),
  }))

  // ── Ledger rows over the union window, split into period vs balance rows ──
  const anchorDates = anchors.map(anchor => anchor.date)
  const comparatives = set.comparatives.filter((value): value is ComparativeId => (COMPARATIVE_IDS as string[]).includes(value))
  const priorPeriods = priorPeriodRanges(set.fiscalYear, asOf, comparatives)
  const balanceWindowFrom = [opening, ...anchorDates].reduce((min, date) => (date < min ? date : min), opening)
  const windowFrom = [balanceWindowFrom, ...priorPeriods.map(period => period.from)].sort()[0]
  const windowTo = [asOf, ...anchorDates].reduce((max, date) => (date > max ? date : max), asOf)
  const rowsRaw = await db.transaction.findMany({
    where: { account: { userId }, accountId: { in: accountIds }, date: { gte: utc(windowFrom), lt: new Date(utc(windowTo).getTime() + 86_400_000) } },
    select: {
      id: true, accountId: true, projectId: true, date: true, amount: true, description: true,
      category: true, categoryId: true, splitRevision: true,
      categoryRef: { select: { id: true, name: true, groupId: true, statementRole: true, userId: true, group: { select: { name: true, taxType: true } } } },
      splits: {
        select: {
          id: true, amount: true, categoryId: true, projectId: true, sortOrder: true,
          category: { select: { id: true, name: true, groupId: true, statementRole: true, userId: true, group: { select: { name: true, taxType: true } } } },
        },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      },
      account: { select: { currency: true } },
      payee: { select: { id: true, name: true, userId: true } },
      receipts: {
        where: { userId },
        select: { id: true, userId: true, projectId: true, project: { select: { userId: true } } },
      },
      bill: {
        select: {
          id: true, userId: true, billNumber: true, projectId: true,
          project: { select: { userId: true } },
          workOrder: { select: { id: true, userId: true, projectId: true, project: { select: { userId: true } } } },
        },
      },
    },
    orderBy: { id: 'asc' },
    take: FETCH_CAP + 1,
  })
  if (rowsRaw.length > FETCH_CAP) {
    throw new FinancialStatementsError(`Too many ledger rows to preview (over ${FETCH_CAP}). Narrow the account scope or use a shorter period.`, 400, 'ROW_LIMIT')
  }

  const txById = new Map(rowsRaw.map(row => [row.id, row]))
  const toCategoryInput = (
    record: { id: string; name: string; statementRole: string | null; groupId: string; group: { name: string; taxType: string | null } },
  ): StatementRowInput['category'] => ({
    id: record.id, name: record.name, statementRole: (record.statementRole ?? null) as StatementRole | null,
    groupId: record.groupId, groupName: record.group.name, groupTaxType: toTaxType(record.group.taxType),
  })
  type RawRow = typeof rowsRaw[number]
  /**
   * Owner- and project-checked H1 evidence for EXPENSE lines. Only identifiers
   * are carried (no file URLs/keys or notes); split-scope withholding happens
   * in the pure classifier once buckets are known.
   */
  const buildRowEvidence = (row: RawRow): StatementRowInput['evidence'] => {
    const payee = row.payee && row.payee.userId === userId ? { id: row.payee.id, name: row.payee.name } : null
    const inPersonalScope = (projectId: string | null) => projectId !== null && excludedProjects.has(projectId)
    const receiptIds = [...new Set((row.receipts ?? [])
      .filter(receipt => receipt.userId === userId && !inPersonalScope(receipt.projectId)
        && (receipt.projectId === null || receipt.project?.userId === userId))
      .map(receipt => receipt.id))].sort()
    const bill = row.bill && row.bill.userId === userId && !inPersonalScope(row.bill.projectId)
      && (row.bill.projectId === null || row.bill.project?.userId === userId) ? row.bill : null
    const workOrderId = bill?.workOrder && bill.workOrder.userId === userId
      && !(bill.workOrder.projectId && inPersonalScope(bill.workOrder.projectId))
      && bill.workOrder.project?.userId === userId ? bill.workOrder.id : null
    return {
      payee, receiptIds,
      billId: bill?.id ?? null,
      billNumber: bill?.billNumber ?? null,
      workOrderId,
      parentSplitCount: row.splits.length,
    }
  }
  /** Expand one fetched transaction into its ledger lines (SDD §3.9). */
  const toLineRows = (row: RawRow): StatementRowInput[] => {
    const base = { transactionId: row.id, accountId: row.accountId, date: iso(row.date), description: row.description, evidence: buildRowEvidence(row) }
    if (row.splits.length === 0 || allocationIgnoresSplits.has(row.id)) {
      const resolved = resolveLedgerCategory(userId, row)
      return [{
        ...base, lineId: row.id, splitId: null, workspaceId: row.projectId, amountCents: centsFromDecimal(row.amount),
        category: resolved.state === 'current' && row.categoryRef ? toCategoryInput(row.categoryRef) : null,
        legacyLabel: resolved.state === 'legacy' ? resolved.label : null,
        ...(allocationIgnoresSplits.has(row.id) ? { allocationIgnoresSplits: true } : {}),
      }]
    }
    return orderSplitLines(row.splits).map(split => {
      const resolved = resolveLedgerCategory(userId, { categoryId: split.categoryId, category: null, categoryRef: split.category })
      return {
        ...base, lineId: ledgerLineId(row.id, split.id), splitId: split.id, workspaceId: split.projectId,
        amountCents: centsFromDecimal(split.amount),
        category: resolved.state === 'current' && split.category ? toCategoryInput(split.category) : null,
        legacyLabel: null,
      }
    })
  }

  // ── Active allocations (rule 1), keyed per ledger line ────────────────────
  const ids = rowsRaw.map(row => row.id)
  const allocationSets = await findInChunks(ids, chunk => db.allocationSet.findMany({
    where: { userId, isActive: true, transactionId: { in: chunk } },
    include: { lines: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] } },
    orderBy: { id: 'asc' },
  }))
  const allocationsByLineId = new Map<string, AllocationPortionInput[]>()
  const allocationIgnoresSplits = new Set<string>()
  const allocatedTx = new Set<string>()
  for (const allocation of allocationSets) {
    if (allocatedTx.has(allocation.transactionId)) continue
    const tx = txById.get(allocation.transactionId)
    if (!tx) continue
    const personal = (id: string | null) => !!id && excludedProjects.has(id)
    if (tx.splits.length && (tx.splits.some(s => personal(s.projectId)) || allocation.lines.some(l => personal(l.projectId))) &&
        allocation.lines.some(l => !l.splitId)) {
      notes.push(`Review allocation ${allocation.id}: it covers a split with personal lines. Classifying lines separately.`)
      continue
    }
    if (allocation.currency !== tx.account.currency) {
      notes.push(`Allocation set ${allocation.id} no longer matches its currency and was ignored.`)
      continue
    }
    // Bridge at the Prisma boundary: AllocationSet/Transaction now expose
    // derivedProjectId/projectId, while the staleness helper is keyed by the
    // workspace spellings — carry both so either spelling resolves.
    const staleSet = {
      derivedCategoryId: allocation.derivedCategoryId,
      derivedWorkspaceId: allocation.derivedProjectId,
      derivedProjectId: allocation.derivedProjectId,
      sourceSplitRevision: allocation.sourceSplitRevision,
    }
    const staleRow = {
      categoryId: tx.categoryId,
      workspaceId: tx.projectId,
      projectId: tx.projectId,
      splitRevision: tx.splitRevision,
    }
    if (isStaleDerivedAllocation(staleSet, staleRow)) {
      notes.push(`Allocation set ${allocation.id} was ignored: ${STALE_ALLOCATION_REASON}.`)
      continue
    }
    const toPortion = (line: (typeof allocation.lines)[number]): AllocationPortionInput =>
      ({ amountCents: centsFromDecimal(line.amount), treatment: line.treatment.toLowerCase() as AllocationPortionInput['treatment'] })
    const sum = allocation.lines.reduce((total, line) => total + centsFromDecimal(line.amount), 0)
    const splitAware = allocation.lines.length > 0 && allocation.lines.every(line => line.splitId != null)
    if (tx.splits.length === 0) {
      if (allocation.lines.length === 0 || sum !== centsFromDecimal(tx.amount)) {
        notes.push(`Allocation set ${allocation.id} no longer sums to its source row and was ignored.`)
        continue
      }
      allocatedTx.add(tx.id)
      if (personal(tx.projectId) || allocation.lines.some(l => personal(l.projectId))) {
        notes.push(`Review allocation ${allocation.id}: it conflicts with a personal assignment.`)
      } else allocationsByLineId.set(tx.id, allocation.lines.map(toPortion))
    } else if (splitAware) {
      const splitIds = new Set(tx.splits.map(split => split.id))
      const bySplit = new Map<string, AllocationPortionInput[]>()
      let valid = allocation.lines.length > 0
      for (const line of allocation.lines) {
        if (!line.splitId || !splitIds.has(line.splitId)) { valid = false; break }
        const list = bySplit.get(line.splitId) ?? []
        list.push(toPortion(line))
        bySplit.set(line.splitId, list)
      }
      if (valid) {
        for (const split of tx.splits) {
          const list = bySplit.get(split.id)
          if (!list || list.reduce((total, portion) => total + portion.amountCents, 0) !== centsFromDecimal(split.amount)) {
            valid = false
            break
          }
        }
      }
      if (!valid) {
        notes.push(`Allocation set ${allocation.id} no longer covers its split lines and was ignored.`)
        continue
      }
      allocatedTx.add(tx.id)
      for (const [splitId, list] of bySplit) {
        if (personal(tx.splits.find(s => s.id === splitId)!.projectId) ||
          allocation.lines.some(l => l.splitId === splitId && personal(l.projectId))) {
          notes.push(`Review allocation ${allocation.id}: a portion conflicts with a personal assignment.`)
        } else allocationsByLineId.set(ledgerLineId(tx.id, splitId), list)
      }
    } else {
      // A legacy transaction-level set on a split row still applies at
      // transaction level; classification raises ALLOCATION_IGNORES_SPLITS.
      if (allocation.lines.length === 0 || sum !== centsFromDecimal(tx.amount)) {
        notes.push(`Allocation set ${allocation.id} no longer sums to its source row and was ignored.`)
        continue
      }
      allocatedTx.add(tx.id)
      allocationsByLineId.set(tx.id, allocation.lines.map(toPortion))
      allocationIgnoresSplits.add(tx.id)
    }
  }

  for (const event of depositEvents) {
    if (!event.transactionId || !event.cashValid || !event.propertyValid) continue
    const row = txById.get(event.transactionId)
    if (!row || row.splits.length || (row.projectId && excludedProjects.has(row.projectId))) continue
    if (allocationsByLineId.get(row.id)?.some(p => p.treatment !== 'refundable_deposit')) {
      notes.push(`Review allocation on ${row.id}: it conflicts with a linked refundable deposit.`)
    }
    allocationsByLineId.set(row.id, [{ treatment: 'refundable_deposit', amountCents: centsFromDecimal(row.amount) }])
  }

  // ── Movement matches (rule 2), filtered to provably valid matches ────────
  const fetchedMatches = await findInChunks(ids, chunk => db.movementMatch.findMany({
    where: { userId, OR: [{ fromTransactionId: { in: chunk } }, { toTransactionId: { in: chunk } }] },
    orderBy: { id: 'asc' },
  }))
  // The chunked OR query can return the same persisted row twice when its
  // legs fall in different chunks. Dedupe by persisted match id only — the
  // same row fetched twice is one match; distinct ids (even identical
  // economics from separate closes) stay separate decisions and still fail
  // closed below, never silently picking a winner. Sort by id so leg
  // counting, iteration and skip notes are deterministic.
  const seenMatchIds = new Set<string>()
  const matches = fetchedMatches.filter(match => {
    if (!match.id) return true
    if (seenMatchIds.has(match.id)) return false
    seenMatchIds.add(match.id)
    return true
  }).sort((a, b) => {
    const left = String(a.id ?? '')
    const right = String(b.id ?? '')
    return left < right ? -1 : left > right ? 1 : 0
  })
  const legCounts = new Map<string, number>()
  for (const match of matches) {
    legCounts.set(match.fromTransactionId, (legCounts.get(match.fromTransactionId) ?? 0) + 1)
    legCounts.set(match.toTransactionId, (legCounts.get(match.toTransactionId) ?? 0) + 1)
  }
  // Signed per-leg inputs: each leg carries the covered cents signed to its
  // own direction plus `leg - matched` as the remainder, so a partial match
  // (e.g. −€110 against +€100) leaves a visible −€10 remainder downstream.
  // One-leg-in-scope boundary: when only one leg's account is in
  // `set.accountIds`, `txById` omits the absent leg and the match is skipped
  // here silently — its currency, splits and duplicate-match validity cannot be
  // verified inside scope. The in-scope leg then classifies on its own
  // category/allocation (the loader asymmetry pinned in classify/preview tests).
  // When both legs are in scope, a skipped match fails closed (it never
  // classifies as a movement) and pushes one deterministic line onto
  // `notes` naming the match and both legs.
  const movementMatchesByLineId = new Map<string, MovementMatchInput>()
  for (const match of matches) {
    const from = txById.get(match.fromTransactionId)
    const to = txById.get(match.toTransactionId)
    if (!from || !to) continue
    const skip = (reason: string) =>
      notes.push(`Movement match ${match.id} was ignored: ${reason} (legs ${from.id}, ${to.id}).`)
    if (from.splits.length > 0 || to.splits.length > 0) {
      const splitLegIds = [...(from.splits.length ? [from.id] : []), ...(to.splits.length ? [to.id] : [])]
      skip(splitLegIds.length === 1 ? `leg ${splitLegIds[0]} has splits` : `legs ${splitLegIds.join(', ')} have splits`)
      continue
    }
    if (from.accountId === to.accountId) {
      skip(`both legs are on the same account ${from.accountId}`)
      continue
    }
    if (from.account.currency !== to.account.currency) {
      skip(`leg currencies differ (${from.account.currency} vs ${to.account.currency})`)
      continue
    }
    const fromCents = centsFromDecimal(from.amount)
    const toCents = centsFromDecimal(to.amount)
    const matchedCents = centsFromDecimal(match.matchedAmount)
    if (fromCents * toCents >= 0 || matchedCents <= 0 || matchedCents > Math.min(Math.abs(fromCents), Math.abs(toCents))) {
      skip('leg signs or the matched amount are invalid')
      continue
    }
    if (legCounts.get(from.id) !== 1 || legCounts.get(to.id) !== 1) {
      skip('a leg is covered by multiple conflicting movement matches')
      continue
    }
    if (movementMatchesByLineId.has(from.id) || movementMatchesByLineId.has(to.id)) {
      skip('a leg is already covered by another movement match')
      continue
    }
    const fromSigned = fromCents < 0 ? -matchedCents : matchedCents
    const toSigned = toCents < 0 ? -matchedCents : matchedCents
    movementMatchesByLineId.set(from.id, {
      matchId: match.id,
      kind: match.kind,
      matchedCents: fromSigned,
      remainderCents: fromCents - fromSigned,
    })
    movementMatchesByLineId.set(to.id, {
      matchId: match.id,
      kind: match.kind,
      matchedCents: toSigned,
      remainderCents: toCents - toSigned,
    })
  }

  const periodRows = rowsRaw.filter(row => iso(row.date) >= periodFrom && iso(row.date) <= asOf).flatMap(toLineRows)
  if (periodRows.length > ROW_CAP) {
    throw new FinancialStatementsError(`Too many ledger lines in the period (over ${ROW_CAP}). Narrow the account scope or use a shorter period.`, 400, 'ROW_LIMIT')
  }
  const rows = periodRows
  const priorRows = rowsRaw.filter(row => priorPeriods.some(period => iso(row.date) >= period.from && iso(row.date) <= period.through)).flatMap(toLineRows)
  for (const period of priorPeriods) {
    if (priorRows.filter(row => row.date <= period.through).length > ROW_CAP) throw new FinancialStatementsError(
      `Too many ledger lines in the ${period.id === 'PRIOR_FY' ? 'prior full-year' : 'prior YTD'} column (over ${ROW_CAP}). Narrow the account scope or turn off that comparative.`, 400, 'ROW_LIMIT')
  }
  const balanceRows = rowsRaw.filter(row => iso(row.date) >= balanceWindowFrom).map(row => ({ transactionId: row.id, accountId: row.accountId,
    date: iso(row.date), amountCents: centsFromDecimal(row.amount) }))

  const currencies = [...new Set(accounts.map(account => account.currency))]
  const currency = currencies.length === 1 && currencies[0] === set.currency ? set.currency : null

  const engine: StatementsEngineInput = {
    scope: {
      entityName: set.entityName,
      basis: set.basis,
      fiscalYear: set.fiscalYear,
      asOfDate: asOf,
      currency,
      accountIds: accounts.map(account => account.id),
      personalWorkspaceIds: [...excludedProjects],
      comparatives,
      includeDepreciation: set.includeDepreciation,
    },
    today: iso(new Date()),
    accounts,
    groups,
    rows,
    ...(priorPeriods.length ? { comparativeRows: priorRows } : {}),
    balanceRows,
    anchors,
    allocationsByLineId,
    movementMatchesByLineId,
    debts,
    balanceItems,
    ...(fixedAssets.length ? { fixedAssets } : {}),
    ...(escrowEntries.length ? { escrowEntries } : {}),
    ...(escrowAnchors.length ? { escrowAnchors } : {}),
    properties,
    leases,
    ...(depositEvents.length ? { depositEvents } : {}),
    ...(invalidDepositEvidence ? { invalidDepositEvidence } : {}),
    waivers: parseWaivers(set.waivers),
  }

  return { engine, categories, notes }
}
