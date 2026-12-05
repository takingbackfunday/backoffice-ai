import { expect, it } from 'vitest'
import { deriveAllocationBatch } from './bulk-allocate'

type Source = Parameters<typeof deriveAllocationBatch>[0]['rows'][number]
const base: Source = {
  transactionId: '', amountCents: -12000, date: '2025-01-01', updatedAt: '2025-02-01T00:00:00.000Z', accountId: 'bank',
  currency: 'USD', description: 'Private memo', activeVersion: null, workspaceId: 'p', project: { id: 'p', type: 'PROPERTY', accountingRole: 'STANDARD' },
  category: { id: 'c', name: 'Supplies', groupName: 'Costs', groupTaxType: 'expense', statementRole: null },
}
const row = (transactionId: string, changes: Partial<Source> = {}): Source => ({ ...base, transactionId, ...changes })

it('derives exact lines, isolates signed offsets, and partitions unsafe rows away from the reviewable subset', () => {
  const rent = { ...base.category!, name: 'Rents received', groupTaxType: 'income' }
  const deposit = { ...base.category!, statementRole: 'DEPOSIT_HELD' as const }
  const rows = [row('expense'), row('refund', { amountCents: 100 }), row('rent-refund', { category: rent }),
    row('personal', { project: { ...base.project!, accountingRole: 'PERSONAL' } }),
    row('catch-all', { project: { ...base.project!, accountingRole: 'UNATTRIBUTED' } }),
    row('legacy', { category: null }), row('allocated', { activeVersion: 1 }), row('movement', { matchedMovement: true }),
    row('deposit-no-link', { category: deposit, amountCents: 12000 }),
    row('deposit-proven', { category: deposit, amountCents: 12000, deposit: { kind: 'HELD', leaseId: 'lease', workspaceId: 'p', amountCents: 12000 } }),
    row('mixed', { category: rent, amountCents: 12000, description: 'Rent minus $100' }),
    row('overhead', { workspaceId: 'shared', project: { id: 'shared', type: 'OTHER', accountingRole: 'SHARED_OVERHEAD' } })]
  const result = deriveAllocationBatch({ rows, filingOwner: 'Owner', filingOwnersByProject: new Map([['p', 'Other filer']]) })
  expect(result.selected.map(({ sourceFingerprint: [id], line, offset }) => [id, line.treatment, offset])).toEqual([
    ['deposit-proven', 'refundable_deposit', false], ['expense', 'expense', false], ['overhead', 'expense', false],
    ['refund', 'expense', true], ['rent-refund', 'rent_income', true],
  ])
  expect(result.selected.find(item => item.sourceFingerprint[0] === 'expense')?.line).toMatchObject({ filingOwner: 'Other filer', amountCents: -12000 })
  expect(result.selected[0].line).toMatchObject({ depositRef: 'lease:lease' })
  expect(result.exceptions.map(item => [item.transactionId, item.reason])).toEqual([
    ['allocated', 'ACTIVE_ALLOCATION'], ['catch-all', 'PROJECT_ATTRIBUTION'], ['deposit-no-link', 'DEPOSIT_EVIDENCE'],
    ['legacy', 'MISSING_CATEGORY'], ['mixed', 'GUARDRAIL'], ['movement', 'MOVEMENT'], ['personal', 'PROJECT_ATTRIBUTION'],
  ])
  expect(result.groups.find(group => group.treatment === 'expense' && group.offset)).toMatchObject({ signedCents: 100, exampleIds: ['refund'] })
  expect(JSON.stringify(result)).not.toContain('Private memo')
})

it('does not guess a filing owner or allow cross-property lines in a property close', () => {
  expect(deriveAllocationBatch({ rows: [row('a')] }).exceptions[0].reason).toBe('MISSING_FILING_OWNER')
  expect(deriveAllocationBatch({ rows: [row('a')], closeWorkspaceId: 'other', filingOwner: 'Owner' }).exceptions[0].reason).toBe('OUT_OF_PROPERTY_SCOPE')
})
