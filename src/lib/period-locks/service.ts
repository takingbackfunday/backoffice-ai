import { z } from 'zod/v4'
import type { Prisma } from '@/generated/prisma/client'
import { acquirePeriodLockGate, PeriodLockError, periodLocksEnabled } from './guard'

const date = z.iso.date().refine(value => value >= '1900-01-01' && value <= '2100-12-31')
const reason = z.string().trim().min(1).max(500)
export const periodLockSetInput = z.strictObject({ date, reason, expectedThrough: date.nullable(), confirmed: z.literal(true) })
export const periodUnlockInput = z.strictObject({ date: date.nullable(), reason, expectedThrough: date, confirmed: z.literal(true) })
type Source = 'SETTINGS' | 'TAX_CLOSE_APPROVAL' | 'STATEMENT_ISSUE'

export async function requirePeriodLockGuard(tx: Prisma.TransactionClient) {
  // Do not allow a lock to be advertised on a schema where the guard script
  // has not been installed, including after a partial deploy.
  const [{ count }] = await tx.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE t.tgenabled IN ('O','A') AND c.relnamespace = current_schema()::regnamespace
      AND ((t.tgname = 'backoffice_period_guard' AND c.relname IN ('Transaction','AllocationSet','AllocationLine',
            'StatementPeriod','StatementLine','TimingItem','MovementMatch','SecurityDepositEvent','AccountBalanceAnchor',
            'DebtBalance','BalanceItem','Account','Debt')) OR (t.tgname = 'backoffice_period_lock_gate' AND c.relname = 'PeriodLock'))`
  if (count !== 14) throw new PeriodLockError('The database period-lock guard is not installed. Period locking is unavailable.', 503, 'LOCK_GUARD_UNAVAILABLE')
}

export async function changePeriodLock(tx: Prisma.TransactionClient, userId: string, input: {
  date: string | null; reason: string; source: Source; sourceId?: string; expectedThrough?: string | null; unlock?: boolean
}) {
  if (!periodLocksEnabled()) throw new PeriodLockError('Record not found.', 404, 'LOCK_DISABLED')
  await requirePeriodLockGuard(tx)
  await acquirePeriodLockGate(tx, userId, true)
  const existing = await tx.periodLock.findUnique({ where: { userId } })
  const previousDate = existing?.lockedThroughDate ?? null
  const previous = previousDate?.toISOString().slice(0, 10) ?? null
  if (input.expectedThrough !== undefined && input.expectedThrough !== previous) throw new PeriodLockError('The lock changed. Reload before proceeding.', 409, 'STALE_PERIOD_LOCK')
  const next = input.date
  if (input.unlock ? (!previous || (next !== null && next >= previous)) : (!next || (previous !== null && next <= previous))) {
    if (input.source !== 'SETTINGS' && next && previous && next <= previous) return { lockedThroughDate: previous }
    throw new PeriodLockError(input.unlock ? 'Choose an earlier date, or clear the lock.' : 'Choose a date after the current lock date.', 400, 'INVALID_PERIOD_LOCK')
  }
  const newDate = next ? new Date(`${next}T00:00:00Z`) : null
  if (newDate) await tx.periodLock.upsert({ where: { userId }, create: { userId, lockedThroughDate: newDate,
    reason: input.reason, source: input.source, sourceId: input.sourceId },
  update: { lockedThroughDate: newDate, reason: input.reason, source: input.source, sourceId: input.sourceId ?? null } })
  else await tx.periodLock.delete({ where: { userId } })
  await tx.periodLockEvent.create({ data: { userId, previousDate, newDate, reason: input.reason, source: input.source,
    action: input.unlock ? (next ? 'MOVE_BACK' : 'UNLOCK') : previous ? 'ADVANCE' : 'LOCK' } })
  return { lockedThroughDate: next }
}
