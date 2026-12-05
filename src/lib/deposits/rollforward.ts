import { groupBy } from '@/lib/group-by'

export const DEPOSIT_KINDS = ['OPENING_BALANCE', 'HELD', 'RETURNED', 'RETAINED_AS_INCOME', 'APPLIED_TO_RENT', 'TRANSFERRED_IN', 'TRANSFERRED_OUT'] as const
export type DepositKind = typeof DEPOSIT_KINDS[number]
export type DepositEvent = {
  id: string; leaseId: string; workspaceId: string; date: string; kind: DepositKind; amountCents: number; currency: string;
  transactionId: string | null; pairedEventId: string | null;
}
export const DEPOSIT_INCOME_LABEL = 'Forfeited / applied security deposits'

export function depositDelta(event: Pick<DepositEvent, 'kind' | 'amountCents'>) {
  return ['OPENING_BALANCE', 'HELD', 'TRANSFERRED_IN'].includes(event.kind) ? event.amountCents : -event.amountCents
}

export function rollDepositForward(events: readonly DepositEvent[], from: string, through: string) {
  const activity: Record<DepositKind, number> = { OPENING_BALANCE: 0, HELD: 0, RETURNED: 0, RETAINED_AS_INCOME: 0,
    APPLIED_TO_RENT: 0, TRANSFERRED_IN: 0, TRANSFERRED_OUT: 0 }
  const days = new Map<string, number>()
  let openingCents = 0
  let closingCents = 0
  for (const event of events) {
    if (event.date > through) continue
    const delta = depositDelta(event)
    closingCents += delta
    if (event.date < from) openingCents += delta
    else activity[event.kind] += event.amountCents
    days.set(event.date, (days.get(event.date) ?? 0) + delta)
  }
  let balance = 0
  const negativeDays: string[] = []
  for (const [date, delta] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
    balance += delta
    if (balance < 0) negativeDays.push(date)
  }
  return { openingCents, closingCents, activity, negativeDays }
}

export function depositIncome(events: readonly DepositEvent[], from: string, through: string) {
  return events.filter(event => event.date >= from && event.date <= through &&
    (event.kind === 'RETAINED_AS_INCOME' || event.kind === 'APPLIED_TO_RENT'))
}

export type DepositCashLine = { transactionId: string; amountCents: number; workspaceId: string | null; currency: string; leaseRef?: string | null }

export function invalidDepositTransfers(events: readonly DepositEvent[]) {
  const byId = new Map(events.map(event => [event.id, event]))
  return events.filter(event => {
    if (event.kind !== 'TRANSFERRED_IN' && event.kind !== 'TRANSFERRED_OUT') return false
    const pair = event.pairedEventId ? byId.get(event.pairedEventId) : undefined
    return !pair || pair.pairedEventId !== event.id || pair.date !== event.date || pair.currency !== event.currency ||
      pair.amountCents !== event.amountCents || pair.leaseId === event.leaseId ||
      pair.kind !== (event.kind === 'TRANSFERRED_IN' ? 'TRANSFERRED_OUT' : 'TRANSFERRED_IN')
  })
}

/** Compare the cash portions to matched events without letting one row net against another. */
export function depositCashConflicts(events: readonly DepositEvent[], lines: readonly DepositCashLine[], requireLeaseRef: boolean) {
  const expected = groupBy(events.filter(event => event.transactionId && (event.kind === 'HELD' || event.kind === 'RETURNED')), event => event.transactionId!)
  const actual = groupBy(lines, line => line.transactionId)
  const conflicts = new Set<string>()
  for (const id of new Set([...expected.keys(), ...actual.keys()])) {
    const matches = expected.get(id) ?? []
    const portions = actual.get(id) ?? []
    if (matches.length !== 1 || !portions.length) { conflicts.add(id); continue }
    const [event] = matches
    if (portions.some(line => line.currency !== event.currency || Math.sign(line.amountCents) !== Math.sign(depositDelta(event)) ||
      (requireLeaseRef ? line.leaseRef !== `lease:${event.leaseId}` || line.workspaceId !== event.workspaceId :
        line.workspaceId !== null && line.workspaceId !== event.workspaceId)) ||
      portions.reduce((sum, line) => sum + line.amountCents, 0) !== depositDelta(event)) conflicts.add(id)
  }
  return [...conflicts].sort()
}
