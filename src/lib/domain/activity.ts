import { reviewPath } from './review-links'
import { reviewPilotEnabled } from './review-pilot'
import type { Tx } from './scope'

/**
 * Stage C C6 · Global IA Activity feed (HA-U8).
 *
 * A unified, read-only feed over `ReviewReceipt` + `MonitorFinding`
 * (C1). Every entry is owner-scoped by `userId`. Nothing is inferred,
 * grouped or auto-selected: receipts show their recorded `summary` and
 * findings show their recorded `summary`, newest first.
 */

export type ActivityEntry =
  | {
      kind: 'receipt'
      id: string
      createdAt: string
      summary: string
      actionType: string
      reviewId: string | null
      href: string | null
    }
  | {
      kind: 'finding'
      id: string
      createdAt: string
      summary: string
      monitorType: string
      dismissedAt: string | null
    }

export type ReceiptRow = {
  id: string
  createdAt: Date
  summary: string
  actionType: string
  reviewId: string | null
}

export type FindingRow = {
  id: string
  createdAt: Date
  summary: string
  monitorType: string
  dismissedAt: Date | null
}

/** Pure merge (no Prisma I/O) — newest first, id tie-break for stability. */
export function mergeActivity(
  receipts: ReceiptRow[],
  findings: FindingRow[],
  limit = 50,
  reviewEnabled = reviewPilotEnabled(),
): ActivityEntry[] {
  const entries: ActivityEntry[] = [
    ...receipts.map((r): ActivityEntry => ({
      kind: 'receipt',
      id: r.id,
      createdAt: r.createdAt.toISOString(),
      summary: r.summary,
      actionType: r.actionType,
      reviewId: r.reviewId,
      href: r.reviewId && reviewEnabled ? reviewPath(r.reviewId) : null,
    })),
    ...findings.map((f): ActivityEntry => ({
      kind: 'finding',
      id: f.id,
      createdAt: f.createdAt.toISOString(),
      summary: f.summary,
      monitorType: f.monitorType,
      dismissedAt: f.dismissedAt?.toISOString() ?? null,
    })),
  ]
  entries.sort((a, b) => {
    const time = Date.parse(b.createdAt) - Date.parse(a.createdAt)
    if (time !== 0) return time
    if (a.kind !== b.kind) return a.kind.localeCompare(b.kind)
    return a.id.localeCompare(b.id)
  })
  return entries.slice(0, limit)
}

export async function listActivity(db: Tx, userId: string, opts: { limit?: number } = {}) {
  const limit = opts.limit ?? 50
  const [receipts, findings] = await Promise.all([
    db.reviewReceipt.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: limit,
      select: { id: true, createdAt: true, summary: true, actionType: true, reviewId: true },
    }),
    db.monitorFinding.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: limit,
      select: {
        id: true, createdAt: true, summary: true, dismissedAt: true,
        monitor: { select: { type: true } },
      },
    }),
  ])
  const entries = mergeActivity(
    receipts.map((r) => ({ id: r.id, createdAt: r.createdAt, summary: r.summary, actionType: r.actionType, reviewId: r.reviewId })),
    findings.map((f) => ({ id: f.id, createdAt: f.createdAt, summary: f.summary, monitorType: f.monitor.type, dismissedAt: f.dismissedAt })),
    limit,
    reviewPilotEnabled(),
  )
  return { entries, note: 'Review receipts and proactive findings, newest first. Dismissed findings stay visible until they age out.' }
}
