/**
 * Payee merge (Phase C, MX-R4.3 — docs/phase-c-design.md, SDD §3.9).
 *
 * Combining duplicate payees is an owner-stated direct write (decision 6):
 * the owner sees the exact preview in chat and confirms that exact scope,
 * then `applyPayeeMerge` re-checks the preview fingerprint inside one
 * transaction, re-points every payee relation, deletes the sources, and
 * writes the `PayeeMergeReceipt` audit/idempotency record in the same
 * transaction. `LedgerChangeSet` reuse was rejected (SDD §2.3): its
 * row-fingerprint machinery fits transaction edits, not entity deletion.
 */
import { createHash } from 'node:crypto'
import { z } from 'zod/v4'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'

const toIsoDate = (date: Date) => date.toISOString().slice(0, 10)

export class PayeeMergeError extends Error {
  constructor(message: string, readonly status = 400, readonly code?: string) {
    super(message)
  }
}

const id = z.string().trim().min(1).max(128)

export const previewPayeeMergeSchema = z.strictObject({
  targetPayeeId: id,
  sourcePayeeIds: z.array(id).min(1).max(10).describe('1-10 distinct duplicate payee IDs to merge away; none may equal the target.'),
})

export const applyPayeeMergeSchema = z.strictObject({
  targetPayeeId: id,
  sourcePayeeIds: z.array(id).min(1).max(10),
  expectedPreviewHash: z.string().regex(/^[0-9a-f]{64}$/).describe('previewHash from preview_payee_merge for this exact scope.'),
  idempotencyKey: z.string().trim().min(1).max(200).describe('Unique per intended merge; a retry with the same key and hash returns the stored receipt.'),
})

export type PayeeMergePreview = {
  targetPayeeId: string
  targetPayeeName: string
  targetTransactionCount: number
  targetVendorId: string | null
  targetDefaultCategoryId: string | null
  sources: {
    payeeId: string
    payeeName: string
    transactionCount: number
    earliestDate: string | null
    latestDate: string | null
    ruleCount: number
    suggestionCount: number
    vendorId: string | null
    defaultCategoryId: string | null
  }[]
  totalTransactionCount: number
  totalRuleCount: number
  totalSuggestionCount: number
  lockedCount: number
  earliestLockedDate: string | null
  vendorConflict: boolean
  inheritedVendorId: string | null
  inheritedDefaultCategoryId: string | null
  previewHash: string
}

export type PayeeMergeReceiptResult = {
  id: string
  targetPayeeId: string
  targetPayeeName: string
  sourcePayeeIds: string[]
  sourcePayeeNames: string[]
  mergedCount: number
  previewHash: string
  idempotencyKey: string
  createdAt: string
  replayed: boolean
}

function normalizeMergeInput(input: { targetPayeeId: string; sourcePayeeIds: string[] }) {
  const sourcePayeeIds = [...new Set(input.sourcePayeeIds)]
  if (sourcePayeeIds.length === 0 || sourcePayeeIds.length > 10) {
    throw new PayeeMergeError('Between 1 and 10 source payees are required.')
  }
  if (sourcePayeeIds.includes(input.targetPayeeId)) {
    throw new PayeeMergeError('The target payee cannot also be a source payee.')
  }
  return { targetPayeeId: input.targetPayeeId, sourcePayeeIds }
}

/** Deterministic preview fingerprint over sorted sources, target, counts, vendor links and rule counts. */
export function computePayeeMergePreviewHash(input: {
  targetPayeeId: string
  targetVendorId: string | null
  sources: { payeeId: string; vendorId: string | null; transactionCount: number; ruleCount: number; suggestionCount: number }[]
  totalTransactionCount: number
}): string {
  const canonical = {
    targetPayeeId: input.targetPayeeId,
    targetVendorId: input.targetVendorId,
    totalTransactionCount: input.totalTransactionCount,
    sources: [...input.sources].sort((a, b) => a.payeeId.localeCompare(b.payeeId))
      .map(source => [source.payeeId, source.vendorId, source.transactionCount, source.ruleCount, source.suggestionCount]),
  }
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex')
}

async function buildPreview(db: Prisma.TransactionClient, userId: string, rawInput: { targetPayeeId: string; sourcePayeeIds: string[] }): Promise<PayeeMergePreview> {
  const input = normalizeMergeInput(rawInput)
  const payees = await db.payee.findMany({
    where: { userId, id: { in: [input.targetPayeeId, ...input.sourcePayeeIds] } },
    select: { id: true, name: true, vendorId: true, defaultCategoryId: true },
  })
  const byId = new Map(payees.map(payee => [payee.id, payee]))
  const target = byId.get(input.targetPayeeId)
  if (!target || input.sourcePayeeIds.some(sourceId => !byId.has(sourceId))) {
    throw new PayeeMergeError('Record not found.', 404)
  }

  const [txGroups, ruleGroups, suggestionGroups, targetCount] = await Promise.all([
    db.transaction.groupBy({
      by: ['payeeId'], where: { payeeId: { in: input.sourcePayeeIds }, account: { userId } },
      _count: { _all: true }, _min: { date: true }, _max: { date: true },
    }),
    db.categorizationRule.groupBy({ by: ['payeeId'], where: { userId, payeeId: { in: input.sourcePayeeIds } }, _count: { _all: true } }),
    db.ruleSuggestion.groupBy({ by: ['payeeId'], where: { userId, payeeId: { in: input.sourcePayeeIds } }, _count: { _all: true } }),
    db.transaction.count({ where: { payeeId: input.targetPayeeId, account: { userId } } }),
  ])
  const txByPayee = new Map(txGroups.map(row => [row.payeeId, row]))
  const rulesByPayee = new Map(ruleGroups.map(row => [row.payeeId, row._count._all]))
  const suggestionsByPayee = new Map(suggestionGroups.map(row => [row.payeeId, row._count._all]))

  const sources = input.sourcePayeeIds.map(sourceId => {
    const payee = byId.get(sourceId)!
    const tx = txByPayee.get(sourceId)
    return {
      payeeId: sourceId,
      payeeName: payee.name,
      transactionCount: tx?._count._all ?? 0,
      earliestDate: tx?._min.date ? toIsoDate(tx._min.date) : null,
      latestDate: tx?._max.date ? toIsoDate(tx._max.date) : null,
      ruleCount: rulesByPayee.get(sourceId) ?? 0,
      suggestionCount: suggestionsByPayee.get(sourceId) ?? 0,
      vendorId: payee.vendorId,
      defaultCategoryId: payee.defaultCategoryId,
    }
  })
  const totalTransactionCount = sources.reduce((sum, source) => sum + source.transactionCount, 0)

  // Vendor disagreement blocks (1099 money); category-default disagreement
  // only means "don't inherit" (decision delivered in the Phase C summary).
  const vendorIds = new Set([target.vendorId, ...sources.map(source => source.vendorId)].filter(Boolean))
  const vendorConflict = vendorIds.size > 1
  const inheritedVendorId = target.vendorId ?? (vendorIds.size === 1 ? [...vendorIds][0] : null)
  const categoryIds = new Set(sources.map(source => source.defaultCategoryId).filter(Boolean))
  const inheritedDefaultCategoryId = target.defaultCategoryId ?? (categoryIds.size === 1 ? [...categoryIds][0] : null)

  // Locked-period exposure: source transactions on/before the owner's lock date.
  const lock = await db.periodLock.findUnique({ where: { userId }, select: { lockedThroughDate: true } })
  let lockedCount = 0
  let earliestLockedDate: string | null = null
  if (lock) {
    const locked = await db.transaction.findMany({
      where: {
        payeeId: { in: input.sourcePayeeIds }, account: { userId },
        date: { lt: new Date(lock.lockedThroughDate.getTime() + 86_400_000) },
      },
      select: { date: true }, orderBy: { date: 'asc' },
    })
    lockedCount = locked.length
    earliestLockedDate = locked[0] ? toIsoDate(locked[0].date) : null
  }

  return {
    targetPayeeId: target.id,
    targetPayeeName: target.name,
    targetTransactionCount: targetCount,
    targetVendorId: target.vendorId,
    targetDefaultCategoryId: target.defaultCategoryId,
    sources,
    totalTransactionCount,
    totalRuleCount: sources.reduce((sum, source) => sum + source.ruleCount, 0),
    totalSuggestionCount: sources.reduce((sum, source) => sum + source.suggestionCount, 0),
    lockedCount,
    earliestLockedDate,
    vendorConflict,
    inheritedVendorId,
    inheritedDefaultCategoryId,
    previewHash: computePayeeMergePreviewHash({
      targetPayeeId: target.id, targetVendorId: target.vendorId, sources, totalTransactionCount,
    }),
  }
}

export async function previewPayeeMerge(userId: string, input: z.infer<typeof previewPayeeMergeSchema>): Promise<PayeeMergePreview> {
  return buildPreview(prisma, userId, input)
}

function serializeReceipt(receipt: {
  id: string; targetPayeeId: string; targetPayeeName: string; sourcePayeeIds: string[]; sourcePayeeNames: string[]
  mergedCount: number; previewHash: string; idempotencyKey: string; createdAt: Date
}, replayed: boolean): PayeeMergeReceiptResult {
  return {
    id: receipt.id, targetPayeeId: receipt.targetPayeeId, targetPayeeName: receipt.targetPayeeName,
    sourcePayeeIds: receipt.sourcePayeeIds, sourcePayeeNames: receipt.sourcePayeeNames,
    mergedCount: receipt.mergedCount, previewHash: receipt.previewHash,
    idempotencyKey: receipt.idempotencyKey, createdAt: receipt.createdAt.toISOString(), replayed,
  }
}

export async function applyPayeeMerge(
  userId: string,
  input: z.infer<typeof applyPayeeMergeSchema>,
): Promise<PayeeMergeReceiptResult> {
  const normalized = normalizeMergeInput(input)
  return prisma.$transaction(async txn => {
    // Idempotent replay FIRST, before any payee-ownership validation: on a
    // retry the source payees are already deleted, so ownership checks would
    // wrongly 404 a merge that already succeeded (SDD §3.9B).
    const existing = await txn.payeeMergeReceipt.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey: input.idempotencyKey } },
    })
    if (existing) {
      if (existing.previewHash !== input.expectedPreviewHash) {
        throw new PayeeMergeError('This idempotency key was already used for a different payee merge.', 409, 'IDEMPOTENCY_CONFLICT')
      }
      return serializeReceipt(existing, true)
    }

    const preview = await buildPreview(txn, userId, normalized)
    if (preview.previewHash !== input.expectedPreviewHash) {
      throw new PayeeMergeError('The payees changed since the preview. Run preview_payee_merge again before applying.', 409, 'STALE_PREVIEW')
    }
    if (preview.lockedCount > 0) {
      throw new PayeeMergeError(
        `${preview.lockedCount} transaction(s) for the source payees fall in a locked period (earliest ${preview.earliestLockedDate}). Merges cannot rewrite locked rows.`,
        409, 'PERIOD_LOCKED')
    }
    if (preview.vendorConflict) {
      throw new PayeeMergeError('The source and target payees link to different vendors. Resolve the vendor links before merging.', 409, 'VENDOR_CONFLICT')
    }

    // Re-point ALL THREE payee relations. Each is optional with Prisma's
    // default SetNull on payee delete, so omitting one would silently
    // detach live rules/suggestions from their payee.
    const merged = await txn.transaction.updateMany({
      where: { payeeId: { in: normalized.sourcePayeeIds }, account: { userId } },
      data: { payeeId: normalized.targetPayeeId },
    })
    await txn.categorizationRule.updateMany({
      where: { userId, payeeId: { in: normalized.sourcePayeeIds } },
      data: { payeeId: normalized.targetPayeeId },
    })
    await txn.ruleSuggestion.updateMany({
      where: { userId, payeeId: { in: normalized.sourcePayeeIds } },
      // payeeName is the denormalized label at suggestion time; move it to the
      // target's canonical name so suggestions don't keep naming a deleted duplicate.
      data: { payeeId: normalized.targetPayeeId, payeeName: preview.targetPayeeName },
    })

    const inheritData: { vendorId?: string; defaultCategoryId?: string } = {}
    if (preview.targetVendorId === null && preview.inheritedVendorId) inheritData.vendorId = preview.inheritedVendorId
    if (preview.targetDefaultCategoryId === null && preview.inheritedDefaultCategoryId) {
      inheritData.defaultCategoryId = preview.inheritedDefaultCategoryId
    }
    if (Object.keys(inheritData).length) {
      await txn.payee.update({ where: { id: normalized.targetPayeeId, userId }, data: inheritData })
    }

    await txn.payee.deleteMany({ where: { userId, id: { in: normalized.sourcePayeeIds } } })

    // Audit + idempotency record in the SAME transaction as the merge
    // (decision 7: names snapshotted alongside IDs).
    const sortedSources = [...preview.sources].sort((a, b) => a.payeeId.localeCompare(b.payeeId))
    const receipt = await txn.payeeMergeReceipt.create({
      data: {
        userId,
        idempotencyKey: input.idempotencyKey,
        previewHash: input.expectedPreviewHash,
        targetPayeeId: preview.targetPayeeId,
        targetPayeeName: preview.targetPayeeName,
        sourcePayeeIds: sortedSources.map(source => source.payeeId),
        sourcePayeeNames: sortedSources.map(source => source.payeeName),
        mergedCount: merged.count,
      },
    })
    return serializeReceipt(receipt, false)
  }, { isolationLevel: 'RepeatableRead' })
}

/**
 * Owner-erasure sweep hook (design doc §Data model): receipts are keyed by a
 * plain userId with no FK, so erasure must delete them explicitly. Wired
 * into the retention CLI's `erase-owner` command alongside the C2 sweep.
 */
export async function eraseOwnerPayeeMergeReceipts(userId: string, db: Prisma.TransactionClient = prisma) {
  if (!userId || userId.trim() !== userId) throw new PayeeMergeError('Expected an exact owner ID.')
  const deleted = await db.payeeMergeReceipt.deleteMany({ where: { userId } })
  return { receipts: deleted.count }
}
