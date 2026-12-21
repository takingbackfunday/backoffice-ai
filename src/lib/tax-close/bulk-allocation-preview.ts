import { z } from 'zod/v4'
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { loadWarningRows, WarningScanError } from '@/lib/tax-warnings/service'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'
import { isPersonal } from '@/lib/workspaces/accounting-role'
import { suggestedRoleFor } from '@/lib/financial-statements/role-suggestions'
import { ledgerLineId } from '@/lib/ledger/ledger-lines'
import { id } from '@/lib/mcp/finance-scope'
import { deriveAllocationBatch } from './bulk-allocate'
import { parsePropertyOwners, TaxCloseServiceError } from './service'
import { centsFromDecimal, centsToString } from './types'
import { isStaleDerivedAllocation } from './allocation-staleness'
import { hashCanonical } from './snapshot'
import { loadDepositEvents } from '@/lib/deposits/service'
import { buildProjectedSummary, type ProjectedCloseSummary } from './projected-summary'

export const allocationOwnerMap = z.record(id, z.string().trim().min(1).max(200))
  .refine(map => Object.keys(map).length <= 200, 'Too many project owners.')

export const bulkAllocationPreviewInput = z.strictObject({
  closeId: id,
  limit: z.number().int().min(1).max(100).default(50),
  offset: z.number().int().min(0).max(20_000).default(0),
  ownerMap: allocationOwnerMap.optional(),
})

export const bulkAllocationPreviewOutput = z.strictObject({
  closeId: z.string(), year: z.number().int(), selectedCount: z.number().int(), exceptionCount: z.number().int(),
  groupCount: z.number().int(), nextOffset: z.number().int().nullable(),
  candidates: z.array(z.strictObject({ transactionId: z.string(), lineId: z.string(), splitId: z.string().nullable(),
    workspaceId: z.string().nullable(), date: z.string(), currency: z.string(), amount: z.string(), treatment: z.string(),
    offset: z.boolean(), previewVersion: z.string() })),
  groups: z.array(z.strictObject({ treatment: z.string(), workspaceId: z.string().nullable(), categoryId: z.string(),
    currency: z.string(), offset: z.boolean(), count: z.number().int(), signedAmount: z.string(), exampleIds: z.array(z.string()) })),
  exceptions: z.array(z.strictObject({ transactionId: z.string(), reason: z.string(), currency: z.string(),
    amount: z.string(), warningCodes: z.array(z.string()).optional() })),
})

/** Advisory only: this does not store an intent or establish filing ownership. */
export async function previewBulkAllocation(userId: string, { closeId, limit, offset, ownerMap }: z.output<typeof bulkAllocationPreviewInput>) {
  if (!closeVelocityEnabled()) throw new TaxCloseServiceError('Record not found.', 404)
  return prisma.$transaction(async tx => {
    const derived = await loadBulkAllocation(tx, userId, closeId, ownerMap)
    const { close, selected, groups, exceptions } = derived
    const versions = transactionPreviewVersions(derived)
    return {
      closeId, year: close.taxYear, selectedCount: new Set(selected.map(row => row.sourceFingerprint[0])).size,
      exceptionCount: exceptions.length, groupCount: groups.length,
      nextOffset: offset + limit < Math.max(selected.length, groups.length, exceptions.length) ? offset + limit : null,
      candidates: selected.slice(offset, offset + limit).map(row => {
        const reviewed = reviewedAllocationRow(derived, row)
        const { sourceFingerprint: [transactionId, , date], line, offset: signedOffset, currency } = reviewed
        const splitId = row.sourceFingerprint[8]
        return { transactionId, lineId: ledgerLineId(transactionId, splitId), splitId, date, currency,
          amount: centsToString(line.amountCents), workspaceId: line.workspaceId,
          treatment: line.treatment, offset: signedOffset, previewVersion: versions.get(transactionId)! }
      }),
      groups: groups.slice(offset, offset + limit).map(({ signedCents, ...group }) => ({ ...group, signedAmount: centsToString(signedCents) })),
      exceptions: exceptions.slice(offset, offset + limit).map(({ amountCents, ...item }) => ({ ...item, amount: centsToString(amountCents) })),
    }
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 })
}

export function reviewedAllocationRow(derived: Awaited<ReturnType<typeof loadBulkAllocation>>, row: ReturnType<typeof deriveAllocationBatch>['selected'][number]) {
  const [transactionId] = row.sourceFingerprint
  return { ...row, currency: derived.currencyById.get(transactionId)!, predecessorId: derived.activeById.get(transactionId)?.[0].id ?? null }
}

/** The public preview token does not commit to a privately stored filing-owner name. */
export function allocationPreviewVersion(row: ReturnType<typeof reviewedAllocationRow>) {
  return hashCanonical({ ...row, line: { ...row.line, filingOwner: undefined } })
}

/**
 * One version per transaction: the UI selects whole transactions, and a split
 * row is all-or-nothing, so its review token covers every derived line.
 */
export function transactionPreviewVersions(derived: Awaited<ReturnType<typeof loadBulkAllocation>>) {
  const byTransaction = new Map<string, string[]>()
  for (const row of derived.selected) {
    const transactionId = row.sourceFingerprint[0]
    const versions = byTransaction.get(transactionId) ?? []
    versions.push(allocationPreviewVersion(reviewedAllocationRow(derived, row)))
    byTransaction.set(transactionId, versions)
  }
  return new Map([...byTransaction].map(([transactionId, versions]) => [transactionId, hashCanonical(versions)]))
}

const splitSelect = {
  id: true, transactionId: true, userId: true, amount: true, categoryId: true, projectId: true, sortOrder: true,
  category: { select: { id: true, userId: true, name: true, statementRole: true,
    group: { select: { userId: true, name: true, taxType: true } } } },
  project: { select: { id: true, userId: true, type: true, accountingRole: true } },
} satisfies Prisma.TransactionSplitSelect

type SplitRow = Prisma.TransactionSplitGetPayload<{ select: typeof splitSelect }>
type AllocationSource = Parameters<typeof deriveAllocationBatch>[0]['rows'][number]

export async function loadBulkAllocation(tx: Prisma.TransactionClient, userId: string, closeId: string,
  ownerMap?: Record<string, string>, selection?: ReadonlySet<string>, filingOwnerOverride?: string | null) {
  const close = await tx.taxClose.findFirst({ where: { userId, id: closeId }, select: {
    projectId: true, taxYear: true, accountIds: true, filingOwner: true, propertyOwners: true,
  } })
  if (!close) throw new TaxCloseServiceError('Record not found.', 404)
  const ownerIds = Object.keys(ownerMap ?? {})
  if (ownerIds.length && await tx.project.count({ where: { userId, id: { in: ownerIds } } }) !== ownerIds.length) {
    throw new TaxCloseServiceError('Record not found.', 404)
  }
  // Precedence (Gate 2): call-time ownerMap → stored close.propertyOwners → close.filingOwner (in derive).
  const effectiveOwnerMap = { ...(parsePropertyOwners(close.propertyOwners) ?? {}), ...(ownerMap ?? {}) }
  const rows = await loadWarningRows(tx, userId, close.taxYear, close.accountIds).catch(error => {
    if (error instanceof WarningScanError) throw new TaxCloseServiceError(error.message, 400)
    throw error
  })
  // Scan the whole close for cross-row warnings even when only a subset is requested.
  const requested = selection ? rows.filter(row => selection.has(row.transactionId)) : rows
  if (selection && requested.length !== selection.size) throw new TaxCloseServiceError('Record not found.', 404)
  if (requested.some(row => row.workspaceId !== null && !(row.project && row.project.id === row.workspaceId))) {
    throw new TaxCloseServiceError('Record not found.', 404)
  }
  // Split rows derive per split line: load the splits of every requested row.
  const splitsByTransaction = new Map<string, SplitRow[]>()
  for (let from = 0; from < requested.length; from += 4_000) {
    const chunk = requested.slice(from, from + 4_000).map(row => row.transactionId)
    const splits = await tx.transactionSplit.findMany({
      where: { transactionId: { in: chunk } }, select: splitSelect,
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    })
    if (splits.some(split => split.userId !== userId ||
      (split.projectId !== null && !(split.project && split.project.userId === userId && split.project.id === split.projectId)))) {
      throw new TaxCloseServiceError('Record not found.', 404)
    }
    for (const split of splits) {
      const list = splitsByTransaction.get(split.transactionId) ?? []
      list.push(split)
      splitsByTransaction.set(split.transactionId, list)
    }
  }
  const hasDepositRole = requested.some(row => {
    const roles = [row.category?.statementRole, ...(splitsByTransaction.get(row.transactionId)?.map(split => split.category?.statementRole) ?? [])]
    return roles.some(role => role === 'DEPOSIT_HELD' || role === 'DEPOSIT_RETURNED')
  })
  const depositEvents = hasDepositRole ? await loadDepositEvents(tx, userId, { workspaceId: close.projectId }) : []
  const deposits = new Map(depositEvents.flatMap(event => event.transactionId && event.cashValid && event.propertyValid &&
    (event.kind === 'HELD' || event.kind === 'RETURNED') ? [[event.transactionId, { leaseId: event.leaseId,
      workspaceId: event.workspaceId, kind: event.kind, amountCents: event.amountCents }] as const] : []))
  const activeById = new Map<string, { id: string; closeId: string; version: number; derivedCategoryId: string | null; derivedProjectId: string | null; sourceSplitRevision: number | null }[]>()
  for (let from = 0; from < requested.length; from += 4_000) {
    const sets = await tx.allocationSet.findMany({
      where: { userId, close: { userId }, isActive: true, transactionId: { in: requested.slice(from, from + 4_000).map(row => row.transactionId) } },
      select: { id: true, closeId: true, transactionId: true, version: true, derivedCategoryId: true, derivedProjectId: true, sourceSplitRevision: true },
      orderBy: [{ transactionId: 'asc' }, { version: 'desc' }],
    })
    for (const set of sets) {
      const active = activeById.get(set.transactionId) ?? []
      active.push(set)
      activeById.set(set.transactionId, active)
    }
  }
  const result = deriveAllocationBatch({
    rows: requested.flatMap((row): AllocationSource[] => {
      const active = activeById.get(row.transactionId) ?? []
      const shared = {
        activeVersion: active[0]?.version ?? null,
        canRederive: active.length === 1 && active[0].closeId === closeId &&
          isStaleDerivedAllocation({ derivedCategoryId: active[0].derivedCategoryId, derivedWorkspaceId: active[0].derivedProjectId, sourceSplitRevision: active[0].sourceSplitRevision }, { categoryId: row.category?.id ?? null, workspaceId: row.workspaceId, splitRevision: row.splitRevision }),
        deposit: deposits.get(row.transactionId),
      }
      const splits = splitsByTransaction.get(row.transactionId)
      if (!splits?.length) return [{ ...row, ...shared, splitId: null, splitRevision: row.splitRevision }]
      return splits.map(split => {
        const splitCategory = split.category?.userId === userId && split.category.group.userId === userId ? split.category : null
        const splitProject = split.project?.userId === userId ? split.project : undefined
        return { ...row, ...shared, splitId: split.id, splitSortOrder: split.sortOrder, splitRevision: row.splitRevision,
          amountCents: centsFromDecimal(split.amount), workspaceId: split.projectId,
          project: splitProject, personalProject: isPersonal(splitProject),
          category: splitCategory ? { id: splitCategory.id, name: splitCategory.name, groupName: splitCategory.group.name,
            groupTaxType: splitCategory.group.taxType, statementRole: splitCategory.statementRole } : null,
          pendingRole: splitCategory && !splitCategory.statementRole ? suggestedRoleFor(splitCategory.name) ?? undefined : undefined }
      })
    }),
    selection, closeWorkspaceId: close.projectId, filingOwner: filingOwnerOverride ?? close.filingOwner,
    filingOwnersByProject: new Map(Object.entries(effectiveOwnerMap)),
  })
  return { ...result, close, activeById, currencyById: new Map(requested.map(row => [row.transactionId, row.currency])) }
}

/**
 * Read-only two-pass projection (MX-R2.3). Pass 1 uses the close's real filing
 * owners (stored `propertyOwners`, then `filingOwner`); pass 2 supplies a sentinel owner so rows blocked only by a missing
 * filing owner still project. The sentinel never leaves this function: only
 * counts and cent totals are returned, never lines or the sentinel name.
 */
export async function loadProjectedCloseSummary(userId: string, closeId: string): Promise<ProjectedCloseSummary> {
  return prisma.$transaction(async tx => {
    const pass1 = await loadBulkAllocation(tx, userId, closeId)
    const pass2 = await loadBulkAllocation(tx, userId, closeId, undefined, undefined, '__PROJECTED__')
    return buildProjectedSummary(pass1, pass2)
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 })
}
