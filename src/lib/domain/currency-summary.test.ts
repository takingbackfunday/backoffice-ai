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
    { currency: 'USD', outflow: '345.01', assignedOutflow: '250.00', personalNet: '-95.01', transactionCount: 2,
      undecidedInflow: '0.00', undecidedOutflow: '0.00' },
    { currency: 'EUR', inflow: '45.01', assignedInflow: '0.00', personalNet: '45.01' },
  ])
  expect(summarize(rows, 'personal')).toMatchObject([{ assignedOutflow: '345.01' }, { assignedInflow: '45.01' }])
})

it('reports undecided business inflow and outflow separately from strict assigned measures', () => {
  const base = { date: new Date('2026-12-01'), account: { currency: 'USD' }, splits: [] }
  const rows = [
    { ...base, amount: money('120.50'), workspace: null, workspaceId: null },
    { ...base, amount: money('-75.25'), workspace: { accountingRole: 'UNATTRIBUTED' }, workspaceId: 'legacy' },
    { ...base, amount: money('-10.00'), workspace: { accountingRole: 'PERSONAL' }, workspaceId: 'personal' },
    { ...base, amount: money('-5.00'), workspace: { accountingRole: 'STANDARD' }, workspaceId: 'oak' },
    { ...base, amount: money(-30.00), splits: [
      { id: 's1', sortOrder: 0, amount: money(-20), workspace: null, workspaceId: null },
      { id: 's2', sortOrder: 1, amount: money(-10), workspace: { accountingRole: 'STANDARD' }, workspaceId: 'oak' },
    ] },
  ] as unknown as BankRecord[]
  expect(summarize(rows, 'property')).toMatchObject([{
    currency: 'USD', inflow: '120.50', outflow: '120.25', assignedInflow: '0.00', assignedOutflow: '15.00',
    personalNet: '-10.00', undecidedLines: 3, undecidedInflow: '120.50', undecidedOutflow: '95.25',
  }])
  expect(summarize(rows, 'freelance')).toMatchObject([{ currency: 'USD', undecidedLines: 3, undecidedInflow: '120.50', undecidedOutflow: '95.25' }])
  expect(summarize(rows, 'personal')).toMatchObject([{ currency: 'USD', assignedInflow: '120.50', assignedOutflow: '120.25', undecidedLines: 0, undecidedInflow: '0.00', undecidedOutflow: '0.00' }])
})
