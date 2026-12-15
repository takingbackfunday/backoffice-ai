import { expect, it } from 'vitest'
import { money } from '@/lib/money'
import { summarize } from './currency-summary'
import type { BankRecord } from './records'

it('keeps unlike currencies and personal-account spending, honoring split IDs regardless of input order', () => {
  const base = { date: new Date('2026-12-01'), account: { currency: 'USD' }, splits: [], workspace: { accountingRole: 'PERSONAL' } }
  const rows = [
    { ...base, amount: money('-45.01') }, { ...base, account: { currency: 'EUR' }, amount: money('45.01') },
    { ...base, amount: money(-300), splits: [
      { id: 'b', sortOrder: 1, amount: money(-50), workspace: base.workspace },
      { id: 'a', sortOrder: 0, amount: money(-250), workspace: { accountingRole: 'STANDARD' } },
    ] },
  ] as unknown as BankRecord[]
  expect(summarize(rows, 'property')).toMatchObject([
    { currency: 'USD', outflow: '345.01', assignedOutflow: '250.00', personalNet: '-95.01', transactionCount: 2 },
    { currency: 'EUR', inflow: '45.01', assignedInflow: '0.00', personalNet: '45.01' },
  ])
  expect(summarize(rows, 'personal')).toMatchObject([{ assignedOutflow: '345.01' }, { assignedInflow: '45.01' }])
})
