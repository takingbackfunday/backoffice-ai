import { expect, it } from 'vitest'
import { money } from '@/lib/money'
import type { ReviewItemState } from '@/generated/prisma/client'
import { partitionReview } from './review-grouping'
import type { BankRecord } from './records'

const updatedAt = new Date('2026-12-01T00:00:00.000Z')
function row(over: Record<string, unknown> = {}) {
  return {
    id: 'tx-1', date: new Date('2026-12-02'), amount: money('-60'), description: 'Bright Cleaning 20001',
    account: { name: 'Checking', currency: 'USD' }, categoryId: 'cat-1', category: 'Cleaning',
    categoryRef: { id: 'cat-1', name: 'Cleaning' }, projectId: null, project: null, payeeId: null,
    importOverlap: false, splits: [], updatedAt, splitRevision: 0,
    invoicePayment: null, securityDepositEvent: null, bill: null,
    ...over,
  } as unknown as BankRecord
}

it('groups undecided categorized rows by merchant and keeps the total invariant', () => {
  const rows = [
    row({ id: 'a' }),
    row({ id: 'b', description: 'Bright Cleaning 20002' }),
    row({ id: 'c', description: 'Harbor Repairs 30001' }),
  ]
  const queue = partitionReview(rows, 'freelance', null, [], [])
  expect(queue.undecided).toHaveLength(2)
  const grouped = queue.undecided.find(i => i.rowCount === 2)!
  expect(grouped.itemKey).toMatch(/^undecided_group:USD:[0-9a-f]{64}$/)
  expect(grouped.reason).toBe('Same payee or similar description — assignment still undecided.')
  expect(grouped.rows.map(r => r.id).sort()).toEqual(['a', 'b'])
  const single = queue.undecided.find(i => i.rowCount === 1)!
  expect(single).toMatchObject({ itemKey: 'undecided:c', reason: 'Category set — assignment still undecided.' })
  expect(queue.total).toBe(3)
})

it('does not group split, linked or locked undecided rows, or rows without a key', () => {
  const splitLine = {
    id: 's1', categoryId: 'cat-1', projectId: null, project: null, amount: money('-60'),
  }
  const splits = [
    row({ id: 'a', splits: [splitLine] }),
    row({ id: 'b', description: 'Bright Cleaning 20002', splits: [splitLine] }),
  ]
  expect(partitionReview(splits, 'freelance', null, [], []).undecided.map(i => i.itemKey).sort())
    .toEqual(['undecided:a', 'undecided:b'])

  const linkedRows = [
    row({ id: 'a', invoicePayment: { voidedAt: null } }),
    row({ id: 'b', description: 'Bright Cleaning 20002', invoicePayment: { voidedAt: null } }),
  ]
  const linkedQueue = partitionReview(linkedRows, 'freelance', null, [], [])
  expect(linkedQueue.undecided.map(i => i.itemKey).sort()).toEqual(['undecided:a', 'undecided:b'])
  expect(linkedQueue.undecided[0].reason).toBe('Linked entry — assignment still undecided.')

  const lockedQueue = partitionReview([row({ id: 'a' }), row({ id: 'b', description: 'Bright Cleaning 20002' })],
    'freelance', '2026-12-31', [], [])
  expect(lockedQueue.undecided.map(i => i.itemKey).sort()).toEqual(['undecided:a', 'undecided:b'])

  const noKey = partitionReview([row({ id: 'a', description: '12345' }), row({ id: 'b', description: '12345' })],
    'freelance', null, [], [])
  expect(noKey.undecided.map(i => i.itemKey).sort()).toEqual(['undecided:a', 'undecided:b'])
})

it('keeps deferred and dismissed dispositions when only the account name changes', () => {
  const rows = [row({ id: 'a' }), row({ id: 'b', description: 'Bright Cleaning 20002' }),
    row({ id: 'c', description: 'Harbor Repairs 30001' })]
  const first = partitionReview(rows, 'freelance', null, [], [])
  const grouped = first.undecided.find(i => i.rowCount === 2)!
  const single = first.undecided.find(i => i.rowCount === 1)!
  const saved = [
    { itemKey: grouped.itemKey, itemType: grouped.itemType, factsVersion: grouped.factsVersion,
      disposition: 'DEFERRED', note: 'later', updatedAt },
    { itemKey: single.itemKey, itemType: single.itemType, factsVersion: single.factsVersion,
      disposition: 'DISMISSED', note: null, updatedAt },
  ] as unknown as ReviewItemState[]
  const renamed = rows.map(r => ({ ...r, account: { name: 'Renamed Checking', currency: 'USD' } }) as BankRecord)
  const second = partitionReview(renamed, 'freelance', null, [], saved)
  expect(second.undecided.find(i => i.itemKey === grouped.itemKey)).toMatchObject({
    disposition: 'DEFERRED', note: 'later', factsVersion: grouped.factsVersion,
  })
  expect(second.undecided.find(i => i.itemKey === grouped.itemKey)?.rows.every(r => r.account === 'Renamed Checking')).toBe(true)
  expect(second.undecided.find(i => i.itemKey === single.itemKey)).toMatchObject({
    disposition: 'DISMISSED', factsVersion: single.factsVersion,
  })
})
