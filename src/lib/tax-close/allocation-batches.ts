import { randomUUID } from 'node:crypto'
import { z } from 'zod/v4'
import { Prisma, type AllocationBatch, type AllocationTreatment, type PrismaClient } from '@/generated/prisma/client'
import { purgeDeadline } from '@/lib/finance/ledger-change-sets/retention-policy'
import { MAX_PAYLOAD_BYTES, QUOTA, QUOTA_WINDOW_MS } from '@/lib/finance/ledger-change-sets/policy'
import { id } from '@/lib/mcp/finance-scope'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'
import { allocationOwnerMap, loadBulkAllocation, reviewedAllocationRow, transactionPreviewVersions } from './bulk-allocation-preview'
import { canonicalJson, hashCanonical } from './snapshot'
import { TaxCloseServiceError } from './service'
import { centsFromDecimal, centsToString } from './types'
import { assertDatesUnlocked } from '@/lib/period-locks/guard'
import { isSerializationConflict } from '@/lib/db-conflicts'
import { withAppUrl } from '@/lib/mcp/app-url'

const MAX_ROWS = 200
const VERSION = 1
const KIND = 'ALLOCATION'
const LIFETIME = 30 * 60_000
const RETIRE_BATCH_SIZE = 100

export const allocationBatchId = z.uuid()
export const allocationBatchProposal = z.strictObject({
  closeId: id, requestId: z.uuid(),
  selection: z.array(id).min(1).max(MAX_ROWS).refine(ids => new Set(ids).size === ids.length, 'Select distinct rows.'),
  ownerMap: allocationOwnerMap.optional(),
  previewVersions: z.record(id, z.string().regex(/^[a-f0-9]{64}$/)).optional(),
}).refine(input => !input.previewVersions || (Object.keys(input.previewVersions).length === input.selection.length &&
  input.selection.every(id => Object.hasOwn(input.previewVersions!, id))), 'Provide a preview version for each selected row.')
export const allocationBatchResolution = z.strictObject({ reviewVersion: z.string().regex(/^[a-f0-9]{64}$/) })
export const allocationBatchAction = z.enum(['apply', 'discard', 'revert'])
export const allocationBatchReceipt = z.strictObject({
  id: allocationBatchId, closeId: id, status: z.enum(['pending', 'applied', 'discarded', 'reverted', 'expired']),
  selectedCount: z.number().int(), exceptionCount: z.number().int(), reviewPath: z.string(), appUrl: z.string().optional(),
  expiresAt: z.string(), resolvedAt: z.string().nullable(), revertedAt: z.string().nullable(),
  groups: z.array(z.strictObject({ treatment: z.string(), workspaceId: z.string().nullable(), categoryId: z.string(), currency: z.string(),
    offset: z.boolean(), count: z.number().int(), signedAmount: z.string(), exampleIds: z.array(z.string()) })),
})

type Derivation = Awaited<ReturnType<typeof loadBulkAllocation>>
type ReviewedRow = ReturnType<typeof reviewedAllocationRow>
type Payload = { rows: ReviewedRow[]; groups: Derivation['groups']; exceptions: Derivation['exceptions']; ownerMap: Record<string, string> }
type Db = Pick<PrismaClient, '$transaction'>

const notFound = () => new TaxCloseServiceError('Record not found.', 404)
const retiredRequest = () => new TaxCloseServiceError('This request ID was retired. Its receipt is no longer available and no proposal was created.', 410)
const stale = () => new TaxCloseServiceError('Rows or their allocation evidence changed. Discard this batch and preview again.', 409, 'STALE_ALLOCATION_BATCH')
const seal = (batchId: string, payload: unknown) => hashCanonical([batchId, payload])

const distinctIds = (ids: Iterable<string | null | undefined>) =>
  [...new Set([...ids].filter((id): id is string => id != null))]

async function assertOwnedProjectIds(tx: Prisma.TransactionClient, userId: string, ids: Iterable<string | null | undefined>, error = stale) {
  const distinct = distinctIds(ids)
  if (distinct.length && await tx.project.count({ where: { userId, id: { in: distinct } } }) !== distinct.length) throw error()
}

async function lockOwnedSources(tx: Prisma.TransactionClient, userId: string, ids: string[]) {
  if (!ids.length) throw stale()
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT t.id FROM "Transaction" t JOIN "Account" a ON a.id = t."accountId"
    WHERE a."userId" = ${userId} AND t.id IN (${Prisma.join(ids)}) ORDER BY t.id FOR SHARE OF t`
  if (locked.length !== ids.length) throw stale()
  await tx.$queryRaw`
    SELECT s.id, s."transactionId" FROM "TransactionSplit" s
    WHERE s."userId" = ${userId} AND s."transactionId" IN (${Prisma.join(ids)})
    ORDER BY s."transactionId", s.id FOR SHARE OF s`
}

function receipt(batch: AllocationBatch, now: Date): z.output<typeof allocationBatchReceipt> {
  const status = batch.state === 'PENDING' ? (now >= batch.expiresAt ? 'expired' : 'pending') :
    batch.state === 'APPLIED' ? 'applied' : batch.state === 'DISCARDED' ? 'discarded' : 'reverted'
  const reviewPath = `/tax-close/${encodeURIComponent(batch.closeId)}/batches/${batch.id}`
  return { id: batch.id, closeId: batch.closeId, status, selectedCount: batch.selectedCount, exceptionCount: batch.exceptionCount,
    reviewPath, appUrl: withAppUrl(reviewPath), expiresAt: batch.expiresAt.toISOString(),
    resolvedAt: batch.resolvedAt?.toISOString() ?? null, revertedAt: batch.revertedAt?.toISOString() ?? null,
    groups: readPayload(batch).groups.map(({ signedCents, ...group }) => ({ ...group, signedAmount: centsToString(signedCents) })) }
}

function readPayload(batch: AllocationBatch): Payload {
  if (batch.payloadVersion !== VERSION || seal(batch.id, batch.payload) !== batch.reviewVersion) {
    throw new TaxCloseServiceError('This batch cannot be verified.', 409)
  }
  return batch.payload as unknown as Payload
}

function reviewedRows(derived: Derivation): ReviewedRow[] {
  return derived.selected.map(row => reviewedAllocationRow(derived, row))
}

function code(error: unknown) {
  return error && typeof error === 'object' && 'code' in error ? error.code : null
}

export function allocationBatchService(db: Db, clock: () => Date = () => new Date()) {
  async function atomic<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>, retryUnique = false): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await db.$transaction(fn, { isolationLevel: 'Serializable', timeout: 20_000 })
      } catch (error) {
        if (attempt < 2 && (isSerializationConflict(error) || (retryUnique && code(error) === 'P2002'))) continue
        if (isSerializationConflict(error) || code(error) === 'P2002') {
          throw new TaxCloseServiceError('The close changed concurrently. Reload this review and try again.', 409)
        }
        throw error
      }
    }
  }

  async function requireOwnedBatch(tx: Prisma.TransactionClient, userId: string, closeId: string, batchId: string, now: Date) {
    const close = await tx.taxClose.findFirst({ where: { id: closeId, userId }, select: { id: true } })
    if (!close) throw notFound()
    const batch = await tx.allocationBatch.findFirst({ where: { id: batchId, userId, closeId, kind: KIND, purgeAt: { gt: now } } })
    if (!batch) throw notFound()
    return batch
  }

  async function propose(userId: string, input: z.input<typeof allocationBatchProposal>) {
    if (!closeVelocityEnabled()) throw notFound()
    const parsed = allocationBatchProposal.safeParse(input)
    if (!parsed.success) throw new TaxCloseServiceError('Provide a request ID and 1–200 distinct ledger rows.', 400)
    const { closeId, ownerMap = {}, selection, previewVersions } = parsed.data
    const requestId = parsed.data.requestId.toLowerCase()
    const where = { userId_requestId: { userId, requestId } }
    const normalized = { closeId, selection: [...selection].sort(), ownerMap, previewVersions }
    const requestHash = hashCanonical(normalized)
    return atomic(async tx => {
      const now = clock()
      const existing = await tx.allocationBatch.findUnique({ where })
      if (existing) {
        if (existing.purgeAt <= now) throw retiredRequest()
        if (existing.kind !== KIND || existing.requestHash !== requestHash) throw new TaxCloseServiceError('Request ID belongs to a different proposal.', 409)
        await requireOwnedBatch(tx, userId, closeId, existing.id, now)
        return receipt(existing, now)
      }
      if (await tx.retiredAllocationBatchRequest.findUnique({ where, select: { requestId: true } })) throw retiredRequest()
      const count = await tx.allocationBatch.count({ where: { userId, createdAt: { gt: new Date(now.getTime() - QUOTA_WINDOW_MS) } } })
      if (count >= QUOTA) throw new TaxCloseServiceError('Too many allocation proposals in the past 24 hours.', 409)
      const derived = await loadBulkAllocation(tx, userId, closeId, ownerMap, new Set(selection))
      const rows = reviewedRows(derived)
      if (previewVersions) {
        const versions = transactionPreviewVersions(derived)
        if (versions.size !== selection.length || [...versions].some(([transactionId, version]) => previewVersions[transactionId] !== version)) throw stale()
      }
      if (!derived.selected.length) throw new TaxCloseServiceError('None of these rows are eligible. Refresh the allocation preview.', 409)
      const batchId = randomUUID()
      const usedOwners = new Set(derived.selected.flatMap(({ line }) => line.filingOwner && line.workspaceId ? [line.workspaceId] : []))
      const payload: Payload = { rows, groups: derived.groups, exceptions: derived.exceptions,
        ownerMap: Object.fromEntries(Object.entries(ownerMap).filter(([projectId]) => usedOwners.has(projectId))) }
      if (Buffer.byteLength(canonicalJson(payload)) > MAX_PAYLOAD_BYTES) throw new TaxCloseServiceError('The proposal is too large. Select fewer rows.', 400)
      const expiresAt = new Date(now.getTime() + LIFETIME)
      const saved = await tx.allocationBatch.create({ data: { id: batchId, userId, closeId, kind: KIND, requestId, requestHash,
        payloadVersion: VERSION, payload: payload as Prisma.InputJsonValue, reviewVersion: seal(batchId, payload),
        selectedCount: new Set(payload.rows.map(row => row.sourceFingerprint[0])).size, exceptionCount: payload.exceptions.length, createdAt: now, expiresAt,
        purgeAt: purgeDeadline('PENDING', expiresAt) } })
      return receipt(saved, now)
    }, true)
  }

  async function verifyRows(tx: Prisma.TransactionClient, batch: AllocationBatch, payload: Payload) {
    const derived = await loadBulkAllocation(tx, batch.userId, batch.closeId, payload.ownerMap,
      new Set(payload.rows.map(row => row.sourceFingerprint[0]))).catch(error => {
      if (error instanceof TaxCloseServiceError && [400, 404].includes(error.status)) throw stale()
      throw error
    })
    if (canonicalJson(reviewedRows(derived)) !== canonicalJson(payload.rows)) throw stale()
  }

  async function review(userId: string, closeId: string, batchId: string) {
    if (!closeVelocityEnabled() || !allocationBatchId.safeParse(batchId).success) throw notFound()
    return db.$transaction(async tx => {
      const now = clock()
      const batch = await requireOwnedBatch(tx, userId, closeId, batchId, now)
      const payload = readPayload(batch)
      await assertOwnedProjectIds(tx, userId, payload.rows.flatMap(row => [row.sourceFingerprint[6], row.line.workspaceId]), notFound)
      const summary = receipt(batch, now)
      let isStale = false
      if (summary.status === 'pending') {
        try { await verifyRows(tx, batch, payload) } catch (error) {
          if (!(error instanceof TaxCloseServiceError) || error.code !== 'STALE_ALLOCATION_BATCH') throw error
          isStale = true
        }
      }
      return { summary, reviewVersion: batch.reviewVersion, isStale, rows: payload.rows, groups: payload.groups, exceptions: payload.exceptions }
    }, { isolationLevel: 'RepeatableRead', timeout: 20_000 })
  }

  async function resolve(userId: string, closeId: string, batchId: string, reviewVersion: string, action: z.output<typeof allocationBatchAction>) {
    if (!closeVelocityEnabled() || !allocationBatchId.safeParse(batchId).success) throw notFound()
    return atomic(async tx => {
      let now = clock()
      const batch = await requireOwnedBatch(tx, userId, closeId, batchId, now)
      const payload = readPayload(batch)
      if (batch.reviewVersion !== reviewVersion) throw new TaxCloseServiceError('The review version does not match. Reload the batch.', 409)
      now = clock()
      if (now >= batch.purgeAt) throw notFound()
      const state = action === 'apply' ? 'APPLIED' : action === 'discard' ? 'DISCARDED' : 'REVERTED'
      if (batch.state === state || (action === 'apply' && batch.state === 'REVERTED')) return receipt(batch, now)
      if (batch.state !== (action === 'revert' ? 'APPLIED' : 'PENDING')) throw new TaxCloseServiceError('This batch has already been resolved.', 409)
      if (action !== 'revert' && now >= batch.expiresAt) throw new TaxCloseServiceError('This proposal expired. Nothing was applied.', 410)
      if (action === 'apply') {
        // An overlapping edit must either be visible to verification or wait
        // for this approval to commit. A fixed-snapshot version change retries.
        const ids = [...new Set(payload.rows.map(row => row.sourceFingerprint[0]))]
        await lockOwnedSources(tx, userId, ids)
        await verifyRows(tx, batch, payload)
        await assertDatesUnlocked(tx, userId, payload.rows.map(row => new Date(`${row.sourceFingerprint[2]}T00:00:00Z`)))
        now = clock()
        if (now >= batch.expiresAt) throw new TaxCloseServiceError('This proposal expired. Nothing was applied.', 410)
      }

      const update: Partial<AllocationBatch> = action === 'revert' ? { state, revertedAt: now, purgeAt: purgeDeadline('APPLIED', now) } : {
        state, resolvedByUserId: userId, resolvedAt: now, purgeAt: purgeDeadline(action === 'apply' ? 'APPLIED' : 'DISCARDED', now),
      }
      const claim = await tx.allocationBatch.updateMany({ where: { id: batchId, userId, state: batch.state, reviewVersion, purgeAt: { gt: now } },
        data: { state, revertedAt: update.revertedAt, resolvedAt: update.resolvedAt, resolvedByUserId: update.resolvedByUserId, purgeAt: update.purgeAt } })
      if (claim.count !== 1) throw stale()
      if (action === 'apply') await applyRows(tx, batch, payload.rows)
      if (action === 'revert') await revertRows(tx, batch)
      return receipt({ ...batch, ...update }, now)
    })
  }

  // Operator-only, even if proposal writes are disabled. Commit the replay
  // barrier and removal together; allocation sets/lines retain their provenance.
  async function retireDue() {
    const dueBy = { kind: KIND, purgeAt: { lte: clock() } }
    return atomic(async tx => {
      const due = await tx.allocationBatch.findMany({
        where: dueBy, orderBy: [{ purgeAt: 'asc' }, { id: 'asc' }],
        select: { id: true, userId: true, requestId: true }, take: RETIRE_BATCH_SIZE,
      })
      if (!due.length) return { retired: 0, mayHaveMore: false }
      const removed = await tx.allocationBatch.deleteMany({ where: { ...dueBy, id: { in: due.map(row => row.id) } } })
      if (removed.count !== due.length) throw new Error('Could not retire the complete allocation batch page.')
      await tx.retiredAllocationBatchRequest.createMany({ data: due.map(({ userId, requestId }) => ({ userId, requestId })) })
      return { retired: removed.count, mayHaveMore: due.length === RETIRE_BATCH_SIZE }
    })
  }

  return { propose, review, resolve, retireDue }
}

async function supersede(tx: Prisma.TransactionClient, batch: AllocationBatch, predecessorId: string, successorId: string) {
  const updated = await tx.allocationSet.updateMany({ where: { id: predecessorId, userId: batch.userId, closeId: batch.closeId,
    isActive: true, supersededById: null }, data: { isActive: false, supersededById: successorId } })
  if (updated.count !== 1) throw stale()
}

async function latestVersions(tx: Prisma.TransactionClient, batch: AllocationBatch, ids: string[]) {
  if (!ids.length) return new Map<string, number>()
  const rows = await tx.allocationSet.groupBy({ by: ['transactionId'], where: { userId: batch.userId, closeId: batch.closeId,
    transactionId: { in: ids } }, _max: { version: true } })
  return new Map(rows.map(row => [row.transactionId, row._max.version ?? 0]))
}

async function applyRows(tx: Prisma.TransactionClient, batch: AllocationBatch, rows: ReviewedRow[]) {
  // One set per transaction; split rows carry every line of the row (SDD §3.9).
  const byTransaction = new Map<string, ReviewedRow[]>()
  for (const row of rows) {
    const transactionId = row.sourceFingerprint[0]
    const list = byTransaction.get(transactionId) ?? []
    list.push(row)
    byTransaction.set(transactionId, list)
  }
  const versions = await latestVersions(tx, batch, [...byTransaction.keys()])
  const sets = [...byTransaction.entries()].map(([transactionId, group]) => {
    const [first] = group
    const [, , , , , derivedCategoryId, derivedWorkspaceId] = first.sourceFingerprint
    const splitAware = group.some(row => row.sourceFingerprint[8] !== null)
    const sourceAmount = group.reduce((sum, row) => sum + row.line.amountCents, 0)
    return { predecessorId: first.predecessorId, set: { id: randomUUID(), userId: batch.userId, closeId: batch.closeId, transactionId,
      currency: first.currency, version: (versions.get(transactionId) ?? 0) + 1, sourceAmount: centsToString(sourceAmount),
      reviewerUserId: batch.userId, batchId: batch.id,
      derivedCategoryId: splitAware ? null : derivedCategoryId, derivedProjectId: splitAware ? null : derivedWorkspaceId,
      sourceSplitRevision: first.sourceFingerprint[9], idempotencyKey: `${batch.requestId}:${transactionId}` },
    lines: group.map(row => ({ ...row.line, splitId: row.sourceFingerprint[8], sortOrder: row.sourceFingerprint[10] })) }
  })
  await tx.allocationSet.createMany({ data: sets.map(({ set }) => set) })
  await tx.allocationLine.createMany({ data: sets.flatMap(({ set, lines }) => lines.map(line => ({ setId: set.id, userId: batch.userId,
    amount: centsToString(line.amountCents), treatment: line.treatment.toUpperCase() as Uppercase<typeof line.treatment>,
    projectId: line.workspaceId, filingOwner: line.filingOwner, tenantRef: line.tenantRef, depositRef: line.depositRef,
    evidenceRef: line.evidenceRef, splitId: line.splitId ?? null, sortOrder: line.sortOrder ?? 0 }))) })
  for (const { set, predecessorId } of sets) if (predecessorId) await supersede(tx, batch, predecessorId, set.id)
}

async function revertRows(tx: Prisma.TransactionClient, batch: AllocationBatch) {
  const active = await tx.allocationSet.findMany({ where: { userId: batch.userId, closeId: batch.closeId, batchId: batch.id, isActive: true },
    include: { supersedes: { where: { userId: batch.userId, closeId: batch.closeId }, include: { lines: true } } }, orderBy: { transactionId: 'asc' } })
  if (!active.length) return
  const ids = active.map(set => set.transactionId)
  if (new Set(ids).size !== ids.length) throw stale()
  await lockOwnedSources(tx, batch.userId, ids)
  const versions = await latestVersions(tx, batch, ids)
  const sources = await tx.transaction.findMany({ where: { id: { in: ids }, account: { userId: batch.userId } },
    select: { id: true, amount: true, date: true, account: { select: { currency: true } } } })
  if (sources.length !== ids.length) throw stale()
  await assertDatesUnlocked(tx, batch.userId, sources.map(row => row.date))
  const byId = new Map(sources.map(row => [row.id, row]))
  const currentSplits = await tx.transactionSplit.findMany({ where: { transactionId: { in: ids } },
    select: { id: true, transactionId: true, userId: true, amount: true } })
  if (currentSplits.some(split => split.userId !== batch.userId)) throw stale()
  const splitsByTransaction = new Map<string, typeof currentSplits>()
  for (const split of currentSplits) {
    const list = splitsByTransaction.get(split.transactionId) ?? []
    list.push(split)
    splitsByTransaction.set(split.transactionId, list)
  }
  const predecessors = active.map(set => {
    if (set.supersedes.length > 1 || set.supersedes.some(previous => previous.transactionId !== set.transactionId)) throw stale()
    return set.supersedes[0]
  })
  for (const previous of predecessors) {
    if (!previous) continue
    if (!previous.lines.length || previous.lines.some(line => line.userId !== batch.userId)) throw stale()
  }
  await assertOwnedProjectIds(tx, batch.userId, predecessors.flatMap(previous =>
    previous ? [previous.derivedProjectId, ...previous.lines.map(line => line.projectId)] : []))
  const successors = active.map((set, index) => {
    const previous = predecessors[index]
    const source = byId.get(set.transactionId)
    if (!source) throw stale()
    const current = splitsByTransaction.get(set.transactionId) ?? []
    let lines: { amount: typeof source.amount; treatment: AllocationTreatment; projectId?: string | null; filingOwner?: string | null;
      tenantRef?: string | null; depositRef?: string | null; evidenceRef?: string | null; sortOrder?: number; splitId?: string | null }[]
    let sourceAmount = source.amount
    let currency = source.account.currency
    if (previous) {
      sourceAmount = previous.sourceAmount
      currency = previous.currency
      const splitIds = previous.lines.map(line => line.splitId)
      const hasSplitIds = splitIds.some(splitId => splitId !== null)
      if (hasSplitIds && splitIds.some(splitId => splitId === null)) throw stale()
      if (current.length && hasSplitIds && (new Set(splitIds).size !== splitIds.length ||
        current.length !== splitIds.length || current.some(split => !splitIds.includes(split.id)))) throw stale()
      if (previous.currency !== source.account.currency || centsFromDecimal(previous.sourceAmount) !== centsFromDecimal(source.amount) ||
        previous.lines.reduce((sum, line) => sum + centsFromDecimal(line.amount), 0) !== centsFromDecimal(source.amount)) throw stale()
      if (current.length && hasSplitIds) {
        const amounts = new Map(current.map(split => [split.id, centsFromDecimal(split.amount)]))
        if (previous.lines.some(line => !line.splitId || amounts.get(line.splitId) !== centsFromDecimal(line.amount))) throw stale()
      }
      // A row unsplit since the batch restores at transaction level, so
      // those restoration lines drop their splitId.
      lines = previous.lines.map(({ amount, treatment, projectId, filingOwner, tenantRef, depositRef, evidenceRef, sortOrder, splitId }) => ({
        amount, treatment, projectId, filingOwner, tenantRef, depositRef, evidenceRef, sortOrder,
        splitId: current.length ? splitId : null,
      }))
    } else {
      lines = [{ amount: source.amount, treatment: 'UNRESOLVED' as const }]
    }
    const next = { id: randomUUID(), userId: batch.userId, closeId: batch.closeId, transactionId: set.transactionId,
      version: (versions.get(set.transactionId) ?? set.version) + 1, sourceAmount, reviewerUserId: batch.userId,
      currency, derivedCategoryId: previous?.derivedCategoryId, derivedProjectId: previous?.derivedProjectId,
      sourceSplitRevision: previous?.sourceSplitRevision ?? null }
    return { previousId: set.id, next, lines: lines.map(line => ({ ...line, setId: next.id, userId: batch.userId })) }
  })
  await tx.allocationSet.createMany({ data: successors.map(({ next }) => next) })
  await tx.allocationLine.createMany({ data: successors.flatMap(({ lines }) => lines) })
  for (const { previousId, next } of successors) await supersede(tx, batch, previousId, next.id)
}
