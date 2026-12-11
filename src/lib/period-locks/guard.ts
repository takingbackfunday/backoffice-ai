import type { Prisma } from '@/generated/prisma/client'

export const periodLocksEnabled = () => process.env.PERIOD_LOCKS_ENABLED === '1'
const isoDay = (date: Date) => date.toISOString().slice(0, 10)

export class PeriodLockError extends Error {
  constructor(message: string, public readonly status = 409, public readonly code = 'PERIOD_LOCKED', public readonly date?: string) { super(message) }
}

export function lockedDateFromError(error: unknown): string | null {
  if (error instanceof PeriodLockError) return error.date ?? null
  if (!(error instanceof Error)) return null
  const { meta } = error as { meta?: { driverAdapterError?: { cause?: { originalMessage?: string } }; message?: string } }
  return [meta?.driverAdapterError?.cause?.originalMessage, meta?.message, error.message].map(message =>
    message?.match(/\bPERIOD_LOCKED:(\d{4}-\d{2}-\d{2})\b/)?.[1]).find(Boolean) ?? null
}

export const periodLockedMessage = (date: string) => `The bookkeeping period for ${date} is locked. Review the lock in the Tax Hub (/tax#period-lock) before changing this row.`

export async function acquirePeriodLockGate(tx: Prisma.TransactionClient, userId: string, exclusive: boolean) {
  if (exclusive) await tx.$queryRaw`SELECT 1 AS acquired FROM pg_advisory_xact_lock(hashtextextended('backoffice:period-lock:' || ${userId}, 0))`
  else await tx.$queryRaw`SELECT 1 AS acquired FROM pg_advisory_xact_lock_shared(hashtextextended('backoffice:period-lock:' || ${userId}, 0))`
}

export async function lockedThrough(tx: Prisma.TransactionClient, userId: string) {
  const lock = await tx.periodLock.findUnique({ where: { userId }, select: { lockedThroughDate: true } })
  return lock ? isoDay(lock.lockedThroughDate) : null
}

export function splitLockedRows<T>(rows: readonly T[], through: string | null, dateOf: (row: T) => Date) {
  let count = 0, firstDate: string | null = null, lastDate: string | null = null
  const unlocked = through ? rows.filter(row => {
    const date = isoDay(dateOf(row))
    if (date > through) return true
    count++
    if (!firstDate || date < firstDate) firstDate = date
    if (!lastDate || date > lastDate) lastDate = date
    return false
  }) : [...rows]
  return { unlocked, lockedRows: { count, firstDate, lastDate } }
}

export async function assertDatesUnlocked(tx: Prisma.TransactionClient, userId: string, dates: Date[]) {
  const through = await lockedThrough(tx, userId)
  const date = dates.map(isoDay).sort().find(day => through && day <= through)
  if (date) throw new PeriodLockError(periodLockedMessage(date), 409, 'PERIOD_LOCKED', date)
}

export class LockedClassificationImpact extends PeriodLockError {
  constructor(public readonly count: number, public readonly through: string) {
    super(`This changes classification for ${count} row(s) in locked periods through ${through}. Review and confirm it in Backoffice.`, 409, 'CONFIRM_LOCKED_IMPACT')
  }
}

/** Global taxonomy changes aren't dated row writes, but must not silently change closed books. */
export async function requireLockedImpactConfirmation(tx: Prisma.TransactionClient, userId: string,
  where: Prisma.TransactionWhereInput, expectedCount?: number) {
  await acquirePeriodLockGate(tx, userId, false)
  const through = await lockedThrough(tx, userId)
  const count = through ? await tx.transaction.count({ where: { AND: [where, { account: { userId }, date: { lt: new Date(Date.parse(through) + 86_400_000) } }] } }) : 0
  if (count !== (expectedCount ?? 0)) throw new LockedClassificationImpact(count, through ?? 'the prior lock date')
}
