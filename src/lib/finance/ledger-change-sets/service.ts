import { randomUUID } from 'node:crypto'
import type { LedgerChangeSet, Prisma, PrismaClient } from '@/generated/prisma/client'
import { editableTransactionWhere } from '@/lib/mcp/finance-scope'
import {
  afterValues, fingerprint, LedgerChangeSetError, LIFETIME_MS, normalizeRequest, notFound, payloadFits,
  proposalInput, QUOTA, QUOTA_WINDOW_MS, readPayload, sameValues, sealPayload, stale, VERSION,
  type Payload, type ProposalInput, type SnapshotRow, type Targets, type Values,
} from './policy'
import { purgeDeadline } from './retention-policy'

const reviewSelect = {
  id: true, accountId: true, date: true, amount: true, updatedAt: true, description: true,
  categoryId: true, category: true, workspaceId: true,
  account: { select: { userId: true, name: true, currency: true } },
  categoryRef: { select: { userId: true, name: true } },
  workspace: { select: { userId: true, name: true } },
} satisfies Prisma.TransactionSelect
type ReviewTransaction = Prisma.TransactionGetPayload<{ select: typeof reviewSelect }>
type Action = 'apply' | 'discard'

function summary(proposal: LedgerChangeSet, now: Date) {
  const { id, state, selectedCount, changedCount, createdAt, expiresAt, resolvedAt } = proposal
  const status = state === 'APPLIED' ? 'applied' : state === 'DISCARDED' ? 'discarded'
    : now >= expiresAt ? 'expired' : 'pending'
  return {
    id, status, selectedCount, changedCount, createdAt: createdAt.toISOString(), expiresAt: expiresAt.toISOString(),
    resolvedAt: resolvedAt?.toISOString() ?? null, reviewPath: `/transactions/change-sets/${id}`,
  } as const
}
export type ChangeSetSummary = ReturnType<typeof summary>
const RETIRE_BATCH_SIZE = 100
const retiredRequest = () => new LedgerChangeSetError(410, 'This request ID was retired. Its receipt is no longer available and no proposal was created.')

function prismaCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined
}

function isWriteConflict(error: unknown) {
  if (prismaCode(error) === 'P2034') return true
  // Prisma 7.6's JS adapters can surface COMMIT failures before mapping them
  // to P2034. Accept only the driver-adapter envelope for the same PG conflicts.
  if (!(error instanceof Error) || error.name !== 'DriverAdapterError') return false
  const cause = error.cause
  return Boolean(cause && typeof cause === 'object' && 'originalCode' in cause
    && (cause.originalCode === '40001' || cause.originalCode === '40P01'))
}

async function resolveTargets(db: Prisma.TransactionClient, userId: string, changes: ProposalInput['changes']): Promise<Targets> {
  const { categoryId, projectId } = changes
  const category = typeof categoryId === 'string' ? await db.category.findFirst({ where: { id: categoryId, userId }, select: { id: true, name: true } }) : categoryId
  const project = typeof projectId === 'string' ? await db.workspace.findFirst({ where: { id: projectId, userId, isActive: true }, select: { id: true, name: true } }) : projectId
  if ((categoryId && !category) || (projectId && !project)) throw notFound()
  return { ...(category !== undefined && { category }), ...(project !== undefined && { project }) }
}

async function resolveRows(db: Prisma.TransactionClient, userId: string, ids: string[]) {
  const rows = await db.transaction.findMany({
    where: { id: { in: ids }, AND: [editableTransactionWhere(userId)] }, select: reviewSelect,
  })
  if (rows.length !== ids.length) throw notFound()
  const byId = new Map(rows.map(row => [row.id, row]))
  return ids.map(id => {
    const row = byId.get(id)
    if (!row || row.account.userId !== userId || (row.categoryId !== null && row.categoryRef?.userId !== userId)
      || (row.workspaceId !== null && row.workspace?.userId !== userId)) throw notFound()
    return row
  })
}

function snapshot(row: ReviewTransaction, targets: Targets): SnapshotRow {
  const before: Values = {
    categoryId: row.categoryId, legacyCategory: row.category, workspaceId: row.workspaceId,
    categoryName: row.categoryRef?.name ?? null, projectName: row.workspace?.name ?? null,
  }
  const base = {
    id: row.id, accountId: row.accountId, accountName: row.account.name, currency: row.account.currency,
    date: row.date.toISOString(), amount: row.amount.toFixed(2), before,
  }
  return { ...base, after: afterValues(before, targets), fingerprint: fingerprint(base, row.updatedAt, row.description) }
}

async function verifiedRows(db: Prisma.TransactionClient, userId: string, payload: Payload) {
  try {
    const targets = await resolveTargets(db, userId, {
      categoryId: payload.targets.category === null ? null : payload.targets.category?.id,
      projectId: payload.targets.project === null ? null : payload.targets.project?.id,
    })
    const rows = await resolveRows(db, userId, payload.rows.map(row => row.id))
    for (const [index, current] of rows.entries()) {
      const reviewed = payload.rows[index]
      const fresh = snapshot(current, targets)
      if (reviewed.fingerprint !== fresh.fingerprint || !sameValues(reviewed.after, fresh.after)) throw stale()
    }
    return rows
  } catch (error) {
    if (error instanceof LedgerChangeSetError && error.status === 404) throw stale()
    throw error
  }
}

type Database = Pick<PrismaClient, 'ledgerChangeSet'> & {
  $transaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>, options: { isolationLevel: 'Serializable'; timeout: number }): Promise<T>
}

export function ledgerChangeSets(db: Database, clock: () => Date = () => new Date()) {
  async function serializable<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await db.$transaction(run, { isolationLevel: 'Serializable', timeout: 15_000 })
      } catch (error) {
        if (!isWriteConflict(error)) throw error
        if (attempt === 2) throw new LedgerChangeSetError(503, 'The ledger is busy. Check the proposal status and try again.')
      }
    }
  }

  async function propose(userId: string, input: ProposalInput) {
    const parsed = proposalInput.safeParse(input)
    if (!parsed.success) throw new LedgerChangeSetError(400, 'Provide a valid request ID, distinct transaction IDs, and at least one change.')
    const { requestId, sortedIds, changes, requestHash } = normalizeRequest(parsed.data)
    const where = { userId_requestId: { userId, requestId } }
    const replay = (record: LedgerChangeSet) => {
      const now = clock()
      if (record.purgeAt <= now) throw retiredRequest()
      if (record.requestHash !== requestHash) throw new LedgerChangeSetError(409, 'This request ID was already used for a different proposal.')
      readPayload(record)
      return summary(record, now)
    }
    async function existingRequest(tx: Prisma.TransactionClient) {
      const existing = await tx.ledgerChangeSet.findUnique({ where })
      if (existing) return replay(existing)
      if (await tx.retiredLedgerChangeSetRequest.findUnique({ where, select: { requestId: true } })) throw retiredRequest()
      return null
    }

    try {
      return await serializable(async tx => {
        const existing = await existingRequest(tx)
        if (existing) return existing
        const count = await tx.ledgerChangeSet.count({ where: { userId, createdAt: { gt: new Date(clock().getTime() - QUOTA_WINDOW_MS) } } })
        if (count >= QUOTA) throw new LedgerChangeSetError(409, 'Too many proposals in the last 24 hours. Try again later.')

        const targets = await resolveTargets(tx, userId, changes)
        const selected = await resolveRows(tx, userId, sortedIds)
        const rows = selected.map(row => snapshot(row, targets)).filter(row => !sameValues(row.before, row.after))
        if (!rows.length) throw new LedgerChangeSetError(400, 'None of the selected transactions would change.')
        const payload: Payload = { version: VERSION, selectedCount: selected.length, targets, rows }
        if (!payloadFits(payload)) throw new LedgerChangeSetError(400, 'The review is too large. Choose fewer transactions.')
        const id = randomUUID()
        const createdAt = clock()
        const expiresAt = new Date(createdAt.getTime() + LIFETIME_MS)
        const data = { id, userId, requestId, requestHash, payloadVersion: VERSION, reviewVersion: sealPayload(id, payload),
          payload, selectedCount: selected.length, changedCount: rows.length, createdAt, expiresAt,
          purgeAt: purgeDeadline('PENDING', expiresAt) }
        readPayload(data)
        return summary(await tx.ledgerChangeSet.create({ data }), createdAt)
      })
    } catch (error) {
      if (prismaCode(error) === 'P2002') {
        const winner = await serializable(existingRequest)
        if (winner) return winner
      }
      throw error
    }
  }

  async function owned(db: Pick<Prisma.TransactionClient, 'ledgerChangeSet'>, userId: string, id: string, now: Date) {
    const record = await db.ledgerChangeSet.findUnique({ where: { id, userId, purgeAt: { gt: now } } })
    if (!record) throw notFound()
    return record
  }

  async function status(userId: string, id: string) {
    const now = clock()
    const record = await owned(db, userId, id, now)
    readPayload(record)
    return summary(record, now)
  }

  async function review(userId: string, id: string) {
    return serializable(async tx => {
      const now = clock()
      const record = await owned(tx, userId, id, now)
      const payload = readPayload(record)
      const result = summary(record, now)
      let isStale = false
      if (result.status === 'pending') {
        try {
          await verifiedRows(tx, userId, payload)
        } catch (error) {
          if (!(error instanceof LedgerChangeSetError) || error.status !== 409) throw error
          isStale = true
        }
      }
      return { summary: result, reviewVersion: record.reviewVersion, rows: payload.rows, isStale }
    })
  }

  async function resolve(userId: string, id: string, reviewVersion: string, action: Action) {
    return serializable(async tx => {
      const now = clock()
      const record = await owned(tx, userId, id, now)
      if (record.reviewVersion !== reviewVersion) throw new LedgerChangeSetError(409, 'The review version does not match. Reload the review.')
      const payload = readPayload(record)
      const state = action === 'apply' ? 'APPLIED' : 'DISCARDED'
      if (record.state === state) return summary(record, now)
      if (record.state !== 'PENDING') throw new LedgerChangeSetError(409, 'This proposal has already been resolved.')
      const expired = () => new LedgerChangeSetError(410, 'This proposal expired. Nothing was applied.')
      if (now >= record.expiresAt) throw expired()
      const rows = action === 'apply' ? await verifiedRows(tx, userId, payload) : []

      const resolvedAt = clock()
      if (resolvedAt >= record.expiresAt) throw expired()
      const result = { state, resolvedAt, resolvedByUserId: userId, purgeAt: purgeDeadline(state, resolvedAt) } as const
      const claim = await tx.ledgerChangeSet.updateMany({
        where: { id, userId, state: 'PENDING', reviewVersion, expiresAt: { gt: resolvedAt } }, data: result,
      })
      if (claim.count !== 1) throw new LedgerChangeSetError(409, 'The proposal changed. Reload the review.')

      for (const [index, row] of rows.entries()) {
        const { after } = payload.rows[index]
        const write = await tx.transaction.updateMany({
          where: {
            id: row.id, accountId: row.accountId, updatedAt: row.updatedAt, date: row.date, amount: row.amount,
            description: row.description, categoryId: row.categoryId, category: row.category, workspaceId: row.workspaceId,
            AND: [editableTransactionWhere(userId)],
          },
          data: {
            ...(payload.targets.category !== undefined && { categoryId: after.categoryId, category: after.legacyCategory }),
            ...(payload.targets.project !== undefined && { workspaceId: after.workspaceId }),
          },
        })
        if (write.count !== 1) throw stale()
      }
      return summary({ ...record, ...result }, resolvedAt)
    })
  }

  // Operator-only maintenance. A committed purge never loses retry protection;
  // a failed or concurrent attempt cannot leave a half-moved snapshot.
  async function retireDue() {
    const cutoff = clock()
    return serializable(async tx => {
      const due = await tx.ledgerChangeSet.findMany({
        where: { purgeAt: { lte: cutoff } }, orderBy: [{ purgeAt: 'asc' }, { id: 'asc' }],
        select: { id: true, userId: true, requestId: true }, take: RETIRE_BATCH_SIZE,
      })
      if (!due.length) return { retired: 0, mayHaveMore: false }
      const removed = await tx.ledgerChangeSet.deleteMany({ where: { id: { in: due.map(row => row.id) }, purgeAt: { lte: cutoff } } })
      if (removed.count !== due.length) throw new Error('Could not retire the complete batch.')
      await tx.retiredLedgerChangeSetRequest.createMany({ data: due.map(({ userId, requestId }) => ({ userId, requestId })) })
      return { retired: removed.count, mayHaveMore: due.length === RETIRE_BATCH_SIZE }
    })
  }

  // Caller must verify the owner, revoke access and drain in-flight C2 requests
  // before erasure. Otherwise a newly authenticated writer could recreate data.
  async function eraseOwner(userId: string) {
    if (!userId || userId.trim() !== userId) throw new Error('Expected an exact owner ID.')
    return serializable(async tx => {
      const where = { userId }
      const snapshots = await tx.ledgerChangeSet.deleteMany({ where })
      const markers = await tx.retiredLedgerChangeSetRequest.deleteMany({ where })
      if (await tx.ledgerChangeSet.count({ where }) || await tx.retiredLedgerChangeSetRequest.count({ where })) {
        throw new Error('Could not verify change-set erasure.')
      }
      return { snapshots: snapshots.count, markers: markers.count }
    })
  }

  return { propose, status, review, resolve, retireDue, eraseOwner }
}
