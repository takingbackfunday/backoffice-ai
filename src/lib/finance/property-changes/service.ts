import { randomUUID } from 'node:crypto'
import type { Prisma, PrismaClient, PropertyChangeIntent } from '@/generated/prisma/client'
import { editableTransactionWhere } from '@/lib/mcp/finance-scope'
import { purgeDeadline } from '@/lib/finance/ledger-change-sets/retention-policy'
import {
  fingerprint, intentIdSchema, LIFETIME_MS, notFound, payloadFits, previewInput,
  PropertyChangeError, QUOTA, QUOTA_WINDOW_MS, readPayload, sameProject, sealPayload, stale,
  VERSION, type Payload, type PreviewInput, type ProjectSide,
} from './policy'
import { withAppUrl } from '@/lib/mcp/app-url'

const reviewSelect = {
  id: true, accountId: true, date: true, amount: true, updatedAt: true, description: true, workspaceId: true,
  account: { select: { userId: true, name: true, currency: true } },
  workspace: { select: { userId: true, name: true } },
  splits: { select: { id: true }, take: 1 },
} satisfies Prisma.TransactionSelect
type ReviewTransaction = Prisma.TransactionGetPayload<{ select: typeof reviewSelect }>

export type Approval = {
  channel: 'mcp_elicitation' | 'mcp_direct' | 'browser'
  clientName?: string | null
  clientVersion?: string | null
}

function summary(record: PropertyChangeIntent, now: Date) {
  const { id, state, createdAt, expiresAt, resolvedAt, approvalChannel } = record
  const status = state === 'APPLIED' ? 'applied' : state === 'DISCARDED' ? 'discarded'
    : now >= expiresAt ? 'expired' : 'pending'
  return {
    id, status, createdAt: createdAt.toISOString(), expiresAt: expiresAt.toISOString(),
    resolvedAt: resolvedAt?.toISOString() ?? null, approvalChannel: approvalChannel ?? null,
    reviewPath: `/transactions/property-changes/${id}`,
    appUrl: withAppUrl(`/transactions/property-changes/${id}`),
  } as const
}
export type PropertyChangeSummary = ReturnType<typeof summary>

function prismaCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined
}

function isWriteConflict(error: unknown) {
  if (prismaCode(error) === 'P2034') return true
  if (!(error instanceof Error) || error.name !== 'DriverAdapterError') return false
  const cause = error.cause
  return Boolean(cause && typeof cause === 'object' && 'originalCode' in cause
    && (cause.originalCode === '40001' || cause.originalCode === '40P01'))
}

async function resolveTarget(
  db: Prisma.TransactionClient, userId: string, projectId: string | null,
): Promise<ProjectSide> {
  if (projectId === null) return { projectId: null, projectName: null }
  const project = await db.workspace.findFirst({ where: { id: projectId, userId, isActive: true }, select: { id: true, name: true } })
  if (!project) throw notFound()
  return { projectId: project.id, projectName: project.name }
}

async function resolveRow(db: Prisma.TransactionClient, userId: string, transactionId: string): Promise<ReviewTransaction> {
  const row = await db.transaction.findFirst({
    where: { id: transactionId, AND: [editableTransactionWhere(userId)] }, select: reviewSelect,
  })
  if (!row || row.account.userId !== userId
    || (row.workspaceId !== null && row.workspace?.userId !== userId)) throw notFound()
  // Split rows carry their project on the lines; the parent is uncategorized
  // by design (SDD §3.9, 409 HAS_SPLITS).
  if (row.splits.length > 0) {
    throw new PropertyChangeError(409, 'This transaction has splits; edit its project through the split editor instead.')
  }
  return row
}

function currentSide(row: ReviewTransaction, userId: string): ProjectSide {
  return {
    projectId: row.workspaceId,
    projectName: row.workspaceId !== null && row.workspace?.userId === userId ? (row.workspace.name ?? null) : null,
  }
}

function snapshot(row: ReviewTransaction, target: ProjectSide) {
  const before = currentSide(row, row.account.userId)
  const base = {
    transactionId: row.id, accountId: row.accountId, accountName: row.account.name, currency: row.account.currency,
    date: row.date.toISOString(), amount: row.amount.toFixed(2), before, after: target,
  }
  return { base, fingerprint: fingerprint(
    { id: row.id, accountId: row.accountId, accountName: row.account.name, currency: row.account.currency,
      date: row.date.toISOString(), amount: row.amount.toFixed(2), before },
    row.updatedAt, row.description) }
}

async function verifiedRow(db: Prisma.TransactionClient, userId: string, payload: Payload, reviewedFingerprint: string) {
  try {
    const target = await resolveTarget(db, userId, payload.after.projectId)
    if (target.projectName !== payload.after.projectName) throw stale()
    const row = await resolveRow(db, userId, payload.transactionId)
    const current = snapshot(row, payload.after)
    if (current.base.accountId !== payload.accountId
      || current.base.accountName !== payload.accountName
      || current.base.currency !== payload.currency
      || current.base.date !== payload.date
      || current.base.amount !== payload.amount
      || !sameProject(current.base.before, payload.before)
      || !sameProject(current.base.after, payload.after)
      || current.fingerprint !== reviewedFingerprint) throw stale()
    return row
  } catch (error) {
    if (error instanceof PropertyChangeError && error.status === 404) throw stale()
    throw error
  }
}

export async function closeImpact(db: Prisma.TransactionClient, userId: string, row: Pick<ReviewTransaction, 'id' | 'date' | 'accountId'>) {
  const closes = await db.taxClose.findMany({ where: { userId, status: 'DRAFT' }, select: { id: true, taxYear: true, accountIds: true } })
  const entries: Payload['closeImpact'] = []
  for (const close of closes) {
    const from = new Date(Date.UTC(close.taxYear, 0, 1))
    const to = new Date(Date.UTC(close.taxYear + 1, 0, 1))
    if (!close.accountIds.includes(row.accountId) || row.date < from || row.date >= to) continue
    const set = await db.allocationSet.findFirst({
      where: { closeId: close.id, transactionId: row.id, userId, isActive: true },
      include: { lines: { orderBy: { sortOrder: 'asc' } } },
    })
    const projects = new Map<string, string | null>()
    if (set) {
      for (const line of set.lines) {
        if (line.workspaceId && !projects.has(line.workspaceId)) projects.set(line.workspaceId, null)
      }
      if (projects.size) {
        const workspaces = await db.workspace.findMany({
          where: { id: { in: [...projects.keys()] }, userId }, select: { id: true, name: true },
        })
        for (const workspace of workspaces) projects.set(workspace.id, workspace.name)
      }
    }
    entries.push({
      closeId: close.id, taxYear: close.taxYear,
      allocationProjects: [...projects.entries()].map(([projectId, projectName]) => ({ projectId, projectName })),
    })
  }
  return entries.sort((a, b) => a.closeId.localeCompare(b.closeId))
}

type Database = Pick<PrismaClient, 'propertyChangeIntent' | 'ledgerChangeSet' | 'transaction' | 'workspace' | 'taxClose' | 'allocationSet'> & {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  $transaction<T>(run: (tx: any) => Promise<T>, options: { isolationLevel: 'Serializable'; timeout: number }): Promise<T>
}

export function propertyChanges(db: Database, clock: () => Date = () => new Date()) {
  async function serializable<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await db.$transaction(run, { isolationLevel: 'Serializable', timeout: 15_000 })
      } catch (error) {
        if (!isWriteConflict(error)) throw error
        if (attempt === 2) throw new PropertyChangeError(503, 'The ledger is busy. Check the property change status and try again.')
      }
    }
  }

  async function owned(exec: Pick<Prisma.TransactionClient, 'propertyChangeIntent'>, userId: string, intentId: string, now: Date) {
    const record = await exec.propertyChangeIntent.findUnique({ where: { id: intentId, userId, purgeAt: { gt: now } } })
    if (!record) throw notFound()
    return record
  }

  function receipt(record: PropertyChangeIntent, payload: Payload, after: ProjectSide, resolvedAt: Date | null) {
    return {
      status: 'applied' as const,
      intentId: record.id, receiptId: record.id,
      before: payload.before, after,
      transactionId: payload.transactionId,
      accountLabel: payload.accountName, date: payload.date.slice(0, 10), amount: payload.amount, currency: payload.currency,
      approvalChannel: record.approvalChannel ?? null,
      resolvedAt: (resolvedAt ?? record.resolvedAt)?.toISOString() ?? null,
      reviewPath: `/transactions/property-changes/${record.id}`,
      appUrl: withAppUrl(`/transactions/property-changes/${record.id}`),
    }
  }

  async function preview(userId: string, input: PreviewInput) {
    const parsed = previewInput.safeParse(input)
    if (!parsed.success) throw new PropertyChangeError(400, 'Provide a valid transaction ID and a project ID (or null to clear).')
    return serializable(async tx => {
      const now = clock()
      const cutoff = new Date(now.getTime() - QUOTA_WINDOW_MS)
      const [changeSetCount, intentCount] = await Promise.all([
        tx.ledgerChangeSet.count({ where: { userId, createdAt: { gt: cutoff } } }),
        tx.propertyChangeIntent.count({ where: { userId, createdAt: { gt: cutoff } } }),
      ])
      if (changeSetCount + intentCount >= QUOTA) {
        throw new PropertyChangeError(409, 'Too many proposals in the last 24 hours. Try again later.')
      }
      const target = await resolveTarget(tx, userId, parsed.data.projectId)
      const row = await resolveRow(tx, userId, parsed.data.transactionId)
      const { base, fingerprint: rowFingerprint } = snapshot(row, target)
      if (sameProject(base.before, base.after)) {
        throw new PropertyChangeError(400, 'The transaction already has that project assignment.')
      }
      const impact = await closeImpact(tx, userId, row)
      const payload: Payload = {
        version: VERSION, ...base, sideEffects: 'none: invoice matching is not run', closeImpact: impact,
      }
      if (!payloadFits(payload)) throw new PropertyChangeError(400, 'The property change is too large.')
      const intentId = randomUUID()
      const createdAt = clock()
      const expiresAt = new Date(createdAt.getTime() + LIFETIME_MS)
      const data = {
        id: intentId, userId, transactionId: row.id, fingerprint: rowFingerprint, payloadVersion: VERSION,
        reviewVersion: sealPayload(intentId, payload), payload, state: 'PENDING' as const,
        createdAt, expiresAt, purgeAt: purgeDeadline('PENDING', expiresAt),
      }
      readPayload(data)
      const record = await tx.propertyChangeIntent.create({ data })
      return {
        intentId: record.id,
        expiresAt: record.expiresAt.toISOString(),
        before: payload.before, after: payload.after,
        transactionId: payload.transactionId,
        accountLabel: payload.accountName, date: payload.date.slice(0, 10), amount: payload.amount, currency: payload.currency,
        sideEffects: payload.sideEffects, closeImpact: payload.closeImpact,
        reviewPath: `/transactions/property-changes/${record.id}`,
        appUrl: withAppUrl(`/transactions/property-changes/${record.id}`),
      }
    })
  }

  async function review(userId: string, intentId: string) {
    const parsed = intentIdSchema.safeParse(intentId)
    if (!parsed.success) throw notFound()
    return serializable(async tx => {
      const now = clock()
      const record = await owned(tx, userId, parsed.data, now)
      const payload = readPayload(record)
      const result = summary(record, now)
      let isStale = false
      if (result.status === 'pending') {
        try {
          await verifiedRow(tx, userId, payload, record.fingerprint)
        } catch (error) {
          if (!(error instanceof PropertyChangeError) || error.status !== 409) throw error
          isStale = true
        }
      }
      return { summary: result, reviewVersion: record.reviewVersion, payload, isStale }
    })
  }

  async function applyWithApproval(userId: string, intentId: string, approval: Approval) {
    const parsed = intentIdSchema.safeParse(intentId)
    if (!parsed.success) throw notFound()
    return serializable(async tx => {
      const now = clock()
      const record = await owned(tx, userId, parsed.data, now)
      const payload = readPayload(record)
      if (record.state === 'APPLIED') return receipt(record, payload, payload.after, null)
      if (record.state === 'DISCARDED') throw new PropertyChangeError(409, 'This property change has already been resolved.')
      if (now >= record.expiresAt) throw new PropertyChangeError(410, 'This property change expired. Nothing was applied.')

      const row = await verifiedRow(tx, userId, payload, record.fingerprint)
      const resolvedAt = clock()
      if (resolvedAt >= record.expiresAt) throw new PropertyChangeError(410, 'This property change expired. Nothing was applied.')
      const claim = await tx.propertyChangeIntent.updateMany({
        where: { id: record.id, userId, state: 'PENDING', reviewVersion: record.reviewVersion, expiresAt: { gt: resolvedAt } },
        data: {
          state: 'APPLIED', resolvedAt, resolvedByUserId: userId, purgeAt: purgeDeadline('APPLIED', resolvedAt),
          approvalChannel: approval.channel,
          elicitationClientName: approval.clientName ?? null, elicitationClientVersion: approval.clientVersion ?? null,
        },
      })
      if (claim.count !== 1) throw new PropertyChangeError(409, 'The property change changed. Reload the review.')

      const write = await tx.transaction.updateMany({
        where: {
          id: row.id, accountId: row.accountId, updatedAt: row.updatedAt, date: row.date, amount: row.amount,
          description: row.description, workspaceId: payload.before.projectId,
          AND: [editableTransactionWhere(userId)],
        },
        data: { workspaceId: payload.after.projectId },
      })
      if (write.count !== 1) throw stale()

      const afterRow = await tx.transaction.findFirst({
        where: { id: payload.transactionId, account: { userId } }, select: reviewSelect,
      })
      const after: ProjectSide = afterRow
        ? { projectId: afterRow.workspaceId, projectName: afterRow.workspaceId !== null && afterRow.workspace?.userId === userId ? (afterRow.workspace.name ?? null) : null }
        : payload.after
      return receipt({ ...record, state: 'APPLIED', resolvedAt, approvalChannel: approval.channel }, payload, after, resolvedAt)
    })
  }

  async function resolveBrowser(userId: string, intentId: string, reviewVersion: string, action: 'apply' | 'discard') {
    const parsed = intentIdSchema.safeParse(intentId)
    if (!parsed.success) throw notFound()
    if (action === 'apply') {
      // Verify the digest rendered by the review page before applying.
      const current = await review(userId, parsed.data)
      if (current.reviewVersion !== reviewVersion) {
        throw new PropertyChangeError(409, 'The review version does not match. Reload the review.')
      }
      if (current.summary.status === 'applied') return current.summary
      if (current.summary.status === 'discarded') throw new PropertyChangeError(409, 'This property change has already been resolved.')
      if (current.summary.status === 'expired') throw new PropertyChangeError(410, 'This property change expired. Nothing was applied.')
      await applyWithApproval(userId, parsed.data, { channel: 'browser' })
      const fresh = await review(userId, parsed.data)
      return fresh.summary
    }
    return serializable(async tx => {
      const now = clock()
      const record = await owned(tx, userId, parsed.data, now)
      if (record.reviewVersion !== reviewVersion) throw new PropertyChangeError(409, 'The review version does not match. Reload the review.')
      readPayload(record)
      if (record.state === 'DISCARDED') return summary(record, now)
      if (record.state === 'APPLIED') throw new PropertyChangeError(409, 'This property change has already been resolved.')
      if (now >= record.expiresAt) throw new PropertyChangeError(410, 'This property change expired. Nothing was applied.')
      const resolvedAt = clock()
      const claim = await tx.propertyChangeIntent.updateMany({
        where: { id: record.id, userId, state: 'PENDING', reviewVersion, expiresAt: { gt: resolvedAt } },
        data: { state: 'DISCARDED', resolvedAt, resolvedByUserId: userId, purgeAt: purgeDeadline('DISCARDED', resolvedAt) },
      })
      if (claim.count !== 1) throw new PropertyChangeError(409, 'The property change changed. Reload the review.')
      return summary({ ...record, state: 'DISCARDED', resolvedAt }, resolvedAt)
    })
  }

  return { preview, review, applyWithApproval, resolveBrowser }
}
