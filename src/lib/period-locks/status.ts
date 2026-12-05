import { z } from 'zod/v4'
import { prisma } from '@/lib/prisma'
import { taxCloseInputFingerprints } from '@/lib/tax-close/report'
import { liveStatementInputFingerprints } from '@/lib/financial-statements/service'
import { changedInputs, readFingerprints } from './drift'
import { periodLocksEnabled, PeriodLockError } from './guard'

const snapshotSummary = z.object({ kind: z.enum(['tax_close', 'statement_set']), id: z.string(), snapshotId: z.string(), revision: z.number().int() })
export const periodLockStatusOutput = z.strictObject({
  lockedThroughDate: z.string().nullable(),
  drift: z.array(snapshotSummary.extend({ changed: z.array(z.string()) })),
  unavailable: z.array(snapshotSummary),
  truncated: z.boolean(),
})

type Status = z.output<typeof periodLockStatusOutput>
function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>)[key] : undefined
}

export async function periodLockStatus(userId: string): Promise<Status> {
  if (!periodLocksEnabled()) throw new PeriodLockError('Record not found.', 404, 'LOCK_DISABLED')
  return prisma.$transaction(async tx => {
    const lock = await tx.periodLock.findUnique({ where: { userId }, select: { lockedThroughDate: true } })
    const through = lock?.lockedThroughDate.toISOString().slice(0, 10) ?? null
    const result: Status = { lockedThroughDate: through, drift: [], unavailable: [], truncated: false }
    if (!through) return result

    const [closes, sets] = await Promise.all([
      tx.taxClose.findMany({ where: { userId, taxYear: { lte: Number(through.slice(0, 4)) }, snapshots: { some: { userId } } },
        orderBy: [{ taxYear: 'desc' }, { id: 'asc' }], take: 26, select: { id: true, taxYear: true,
          snapshots: { where: { userId }, orderBy: { revision: 'desc' }, take: 1, select: { id: true, revision: true, sourceVersions: true } } } }),
      tx.financialStatementSet.findMany({ where: { userId, snapshots: { some: { userId } } }, orderBy: [{ fiscalYear: 'desc' }, { id: 'asc' }], take: 26,
        select: { id: true, snapshots: { where: { userId }, orderBy: { revision: 'desc' }, take: 1, select: { id: true, revision: true, payload: true } } } }),
    ])
    result.truncated = closes.length > 25 || sets.length > 25
    async function compare(record: z.output<typeof snapshotSummary>, frozen: unknown, load: () => Promise<Record<string, string>>) {
      const baseline = readFingerprints(frozen)
      if (!baseline) { result.unavailable.push(record); return }
      try {
        const changed = changedInputs(baseline, await load())
        if (changed.length) result.drift.push({ ...record, changed })
      } catch {
        // An input that cannot currently be read is not evidence of equality.
        result.unavailable.push(record)
      }
    }
    for (const close of closes.slice(0, 25)) {
      const [snapshot] = close.snapshots
      if (!snapshot || `${close.taxYear}-12-31` > through) continue
      await compare({ kind: 'tax_close', id: close.id, snapshotId: snapshot.id, revision: snapshot.revision }, field(snapshot.sourceVersions, 'inputFingerprints'),
        () => taxCloseInputFingerprints(tx, userId, close.id))
    }
    for (const set of sets.slice(0, 25)) {
      const [snapshot] = set.snapshots
      if (!snapshot) continue
      const asOf = field(field(snapshot.payload, 'scope'), 'asOfDate')
      if (typeof asOf !== 'string' || asOf > through) continue
      await compare({ kind: 'statement_set', id: set.id, snapshotId: snapshot.id, revision: snapshot.revision }, field(snapshot.payload, 'inputFingerprints'),
        () => liveStatementInputFingerprints(tx, userId, set.id))
    }
    return result
  }, { isolationLevel: 'RepeatableRead', timeout: 30_000 })
}
