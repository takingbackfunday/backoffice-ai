import { expect, it } from 'vitest'
import { depositCashConflicts, invalidDepositTransfers, rollDepositForward, type DepositEvent } from './rollforward'

const entry = (id: string, kind: DepositEvent['kind'], amountCents: number, changes: Partial<DepositEvent> = {}): DepositEvent => ({
  id, kind, amountCents, currency: 'USD', leaseId: 'lease', workspaceId: 'property', date: '2025-02-01', transactionId: null, pairedEventId: null, ...changes,
})

it('ties both leases through a paired transfer and reports negative histories', () => {
  const opening = entry('opening', 'OPENING_BALANCE', 200_000, { date: '2024-12-31' })
  const income = entry('income', 'RETAINED_AS_INCOME', 10_000)
  const outgoing = entry('out', 'TRANSFERRED_OUT', 190_000, { pairedEventId: 'in' })
  const incoming = entry('in', 'TRANSFERRED_IN', 190_000, { pairedEventId: 'out', leaseId: 'renewal' })
  expect(invalidDepositTransfers([outgoing, incoming])).toEqual([])
  expect(invalidDepositTransfers([outgoing, { ...incoming, amountCents: 189_999 }]).map(event => event.id)).toEqual(['out', 'in'])
  expect(rollDepositForward([opening, income, outgoing], '2025-01-01', '2025-12-31')).toMatchObject({ openingCents: 200_000, closingCents: 0, negativeDays: [] })
  expect(rollDepositForward([incoming], '2025-01-01', '2025-12-31').closingCents).toBe(190_000)
  expect(rollDepositForward([outgoing], '2025-01-01', '2025-12-31').negativeDays).toEqual(['2025-02-01'])
})

it('does not net mismatched cash links or accept a deposit allocation on the wrong lease', () => {
  const held = entry('held', 'HELD', 50_000, { transactionId: 'receipt' })
  const returned = entry('returned', 'RETURNED', 50_000, { transactionId: 'refund' })
  const line = { transactionId: 'receipt', amountCents: 50_000, workspaceId: 'property', currency: 'USD', leaseRef: 'lease:lease' }
  expect(depositCashConflicts([held, returned], [line, { ...line, transactionId: 'refund', amountCents: -50_000 }], true)).toEqual([])
  expect(depositCashConflicts([held, returned], [line, { ...line, transactionId: 'refund', amountCents: -50_000, leaseRef: 'lease:other' }], true)).toEqual(['refund'])
  expect(depositCashConflicts([held, returned], [], true)).toEqual(['receipt', 'refund'])
})
