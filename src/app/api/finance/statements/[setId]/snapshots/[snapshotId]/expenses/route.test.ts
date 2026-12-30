import { beforeEach, expect, it, vi } from 'vitest'
import { hashCanonical } from '@/lib/tax-close/snapshot'
import { GET } from './route'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), getSnapshot: vi.fn(), enabled: vi.fn() }))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/financial-statements/config', () => ({ financialStatementsEnabled: mocks.enabled }))
vi.mock('@/lib/financial-statements/service', () => ({
  financialStatements: { getSnapshot: mocks.getSnapshot }, FinancialStatementsError: class extends Error {},
}))

const read = (setId = 'set') => GET(new Request('http://localhost/'), {
  params: Promise.resolve({ setId, snapshotId: 'saved' }),
})
const line = {
  transactionId: 'tx', date: '2026-01-03', bucket: 'EXPENSE', accountId: 'acc', groupId: 'repairs',
  categoryId: 'cat', categoryName: 'Plumbing', amountCents: -7000,
}
const evidence = {
  description: 'Shared parent', payee: { id: 'p', name: 'Supplier' }, receiptIds: ['r1', 'r2'],
  billId: 'b', billNumber: '789', workOrderId: 'order',
}
function saved(classified: object[]) {
  const payload = {
    kind: 'financial-statements', scope: { setId: 'set', accountIds: ['acc'], currency: 'GBP', entityName: 'Saved entity' },
    balanceSheet: { accounts: [{ accountId: 'acc', accountName: 'Saved checking' }] },
    incomeStatement: { from: '2026-01-01', to: '2026-01-31', operatingExpenses: [{ groupId: 'repairs' }] },
    classified,
  }
  return { setId: 'set', revision: 2, isDraft: false, payload, contentHash: hashCanonical(payload) }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.enabled.mockReturnValue(true)
  mocks.auth.mockResolvedValue({ userId: 'owner', sessionClaims: { metadata: { role: 'owner' } } })
})

it('checks the session, role, flag, set and stored hash before returning a revision', async () => {
  mocks.auth.mockResolvedValueOnce({}).mockResolvedValueOnce({ userId: 'tenant', sessionClaims: { metadata: { role: 'tenant' } } })
  expect((await read()).status).toBe(401)
  expect((await read()).status).toBe(403)
  mocks.enabled.mockReturnValueOnce(false)
  expect((await read()).status).toBe(404)
  expect(mocks.getSnapshot).not.toHaveBeenCalled()
  const row = saved([line])
  mocks.getSnapshot.mockResolvedValue(row)
  expect((await read('other')).status).toBe(404)
  row.payload.classified.push(line)
  expect((await read()).status).toBe(409)
})

it('uses only saved in-scope portions, separates legacy labels and never fills missing evidence', async () => {
  mocks.getSnapshot.mockResolvedValue(saved([
    line, { ...line, transactionId: 'legacy', categoryId: null, amountCents: 500 },
    ...[{ accountId: 'other' }, { bucket: 'TRANSFER' }, { groupId: 'interest' }, { date: '2025-12-31' }]
      .map((extra, i) => ({ ...line, ...extra, transactionId: `ignored-${i}`, evidence })),
  ]))
  const response = await read()
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  expect(mocks.getSnapshot).toHaveBeenCalledWith('owner', 'saved')
  const { data } = await response.json()
  expect(data.currency).toBe('GBP')
  expect(data.expenseDetails.context).toMatch(/Issued revision 2.*Saved entity.*Saved checking/)
  expect(data.expenseDetails.categories).toMatchObject([
    { categoryId: 'cat', amountCents: -7000, lines: [{ state: 'unavailable', links: [] }] },
    { categoryId: null, amountCents: 500, lines: [{ state: 'unavailable', links: [] }] },
  ])
  expect(JSON.stringify(data)).not.toContain('Shared parent')
  expect(data).not.toHaveProperty('classified')
})

it('withholds shared links and whole amounts for split or allocation subsets of the saved entry', async () => {
  for (const splitId of ['s1', null]) {
    mocks.getSnapshot.mockResolvedValue(saved([
      { ...line, splitId, evidence },
      { ...line, splitId: splitId ? 's2' : null, amountCents: -3000, bucket: 'OWNER_DRAW' },
    ]))
    const { data } = await (await read()).json()
    expect(data.expenseDetails.categories[0].lines).toEqual([{
      date: line.date, state: 'withheld', contributionCents: -7000, bankAmountCents: null,
      payee: null, description: null, links: [],
    }])
  }
})

it('ties signed split contributions and links each recorded document just once', async () => {
  mocks.getSnapshot.mockResolvedValue(saved([
    { ...line, splitId: 's1', evidence }, { ...line, splitId: 's2', amountCents: -3000, evidence },
  ]))
  const { data } = await (await read()).json()
  expect(data.expenseDetails.categories).toMatchObject([{ amountCents: -10000, lines: [
    { contributionCents: -7000, bankAmountCents: -10000, links: [
      { href: '/transactions/tx' }, { href: '/receipts?transactionId=tx&receiptId=r1' },
      { href: '/receipts?transactionId=tx&receiptId=r2' }, { href: '/transactions/tx?billId=b' },
      { href: '/transactions/tx?billId=b&workOrderId=order' },
    ] },
    { contributionCents: -3000, bankAmountCents: -10000, links: [] },
  ] }])
})
