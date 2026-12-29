import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ auth: vi.fn(), findFirst: vi.fn(), update: vi.fn(), match: vi.fn(), projectFindFirst: vi.fn(), splitCount: vi.fn(), movementFindFirst: vi.fn(), queryRaw: vi.fn(), runTransaction: vi.fn(), prefFindUnique: vi.fn(), commit: vi.fn(), preview: vi.fn(), deleteOwnedTransactions: vi.fn() }))
vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/transactions/delete-transactions', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/transactions/delete-transactions')>()
  return { ...actual, deleteOwnedTransactions: mocks.deleteOwnedTransactions }
})
vi.mock('@/lib/prisma', () => ({ prisma: {
  transaction: { findFirst: mocks.findFirst, update: mocks.update },
  transactionSplit: { count: mocks.splitCount },
  movementMatch: { findFirst: mocks.movementFindFirst },
  project: { findFirst: mocks.projectFindFirst },
  userPreference: { findUnique: mocks.prefFindUnique },
  $queryRaw: mocks.queryRaw,
  $transaction: mocks.runTransaction,
} }))
vi.mock('@/lib/invoice-matching', () => ({ matchInvoicePayments: mocks.match }))
vi.mock('@/lib/domain/assignment', () => ({ commitAssignment: mocks.commit, previewAssignment: mocks.preview }))

import { DELETE, PATCH } from './route'

const originalDate = new Date('2026-10-09T00:00:00.000Z')
let storedDate: Date
const patch = (body: unknown) => PATCH(new Request('http://localhost/api/transactions/synthetic-row', {
  method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
}), { params: Promise.resolve({ id: 'synthetic-row' }) })

beforeEach(() => {
  vi.resetAllMocks()
  storedDate = originalDate
  mocks.auth.mockResolvedValue({ userId: 'synthetic-owner' })
  mocks.findFirst.mockResolvedValue({ id: 'synthetic-row', date: storedDate, projectId: null })
  mocks.projectFindFirst.mockResolvedValue({ id: 'proj-1', userId: 'synthetic-owner', isActive: true, accountingRole: 'STANDARD', type: 'CLIENT' })
  mocks.splitCount.mockResolvedValue(0)
  mocks.movementFindFirst.mockResolvedValue(null)
  mocks.prefFindUnique.mockResolvedValue({ businessType: 'freelance' })
  mocks.commit.mockResolvedValue({ actionType: 'ASSIGNMENT_SET', before: { projectId: null }, after: { projectId: 'proj-1' } })
  mocks.deleteOwnedTransactions.mockResolvedValue({ ok: true, deletedIds: ['synthetic-row'], deletedCount: 1, unlinkedReceiptCount: 0 })
  mocks.update.mockImplementation(async ({ data }) => {
    storedDate = data.date ?? storedDate
    return { id: 'synthetic-row', date: storedDate }
  })
  mocks.queryRaw.mockImplementation(async (...args: unknown[]) => {
    const ids = args.at(-1)
    return Array.isArray(ids) ? ids.map(id => ({ id })) : [{ acquired: 1 }]
  })
  mocks.runTransaction.mockImplementation(async (cb: (tx: unknown) => unknown) => cb({
    $queryRaw: mocks.queryRaw,
    transaction: { update: mocks.update },
    movementMatch: { findFirst: mocks.movementFindFirst },
  }))
})

describe('PATCH transaction calendar date with mocked storage', () => {
  it.each(['2026-03-08', '2026-11-01', '2024-02-29', '2027-01-01'])('persists %s at UTC midnight without changing the day', async day => {
    const timestamp = `${day}T00:00:00.000Z`
    const response = await patch({ date: timestamp })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { id: 'synthetic-row', date: timestamp }, error: null })
    expect(storedDate.toISOString()).toBe(timestamp)
    expect(mocks.findFirst).toHaveBeenCalledExactlyOnceWith({ where: { id: 'synthetic-row', account: { userId: 'synthetic-owner' } } })
    expect(mocks.update.mock.calls[0][0].data.date).toEqual(new Date(timestamp))
    expect(mocks.match).not.toHaveBeenCalled()
  })

  it.each(['not-a-date', '2026-03-08', '2026-02-30T00:00:00.000Z', '', null])('rejects an invalid date (%s) before touching storage', async date => {
    const response = await patch({ date })
    expect(response.status).toBe(400)
    expect(mocks.findFirst).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
    expect(storedDate).toEqual(originalDate)
  })

  it('does not clear the date when another field is patched', async () => {
    const response = await patch({ notes: 'Synthetic note' })
    expect(response.status).toBe(200)
    expect(mocks.update.mock.calls[0][0].data).toEqual({ notes: 'Synthetic note' })
    expect(storedDate).toEqual(originalDate)
  })

  it.each([{ amount: -99 }, { date: '2026-03-08T00:00:00.000Z' }])(
    'blocks a matched movement leg from changing %j until unmatch', async body => {
      mocks.movementFindFirst.mockResolvedValue({ id: 'match-1' })
      const response = await patch(body)
      expect(response.status).toBe(409)
      const json = await response.json()
      expect(json.error).toContain('Unmatch it in Tax Close before changing its amount or date')
      expect(json.error).toContain('finalized closes and locked periods cannot be changed')
      expect(json.meta).toMatchObject({ code: 'MATCHED_MOVEMENT' })
      expect(mocks.update).not.toHaveBeenCalled()
      expect(mocks.movementFindFirst).toHaveBeenCalledWith({
        where: { userId: 'synthetic-owner', OR: [{ fromTransactionId: 'synthetic-row' }, { toTransactionId: 'synthetic-row' }] },
        select: { id: true },
      })
    },
  )

  it('allows notes edits on a matched leg and shape edits on an unmatched leg', async () => {
    mocks.movementFindFirst.mockResolvedValue({ id: 'match-1' })
    expect((await patch({ notes: 'Still allowed' })).status).toBe(200)
    expect(mocks.movementFindFirst).not.toHaveBeenCalled()
    expect(mocks.runTransaction).not.toHaveBeenCalled()
    mocks.movementFindFirst.mockResolvedValue(null)
    expect((await patch({ amount: -99 })).status).toBe(200)
    expect(mocks.runTransaction).toHaveBeenCalledOnce()
    expect(mocks.update).toHaveBeenCalled()
  })

  it('rejects an accountId change before looking up or updating the transaction', async () => {
    const response = await patch({ accountId: 'acct-2' })
    expect(response.status).toBe(400)
    expect(mocks.findFirst).not.toHaveBeenCalled()
    expect(mocks.runTransaction).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('maps an exhausted edit conflict to 409 EDIT_CONFLICT without updating', async () => {
    mocks.runTransaction.mockRejectedValue(Object.assign(new Error('serialization failure'), { code: 'P2034' }))
    const response = await patch({ amount: -99 })
    const json = await response.json()
    expect(response.status).toBe(409)
    expect(json).toMatchObject({
      error: 'The transaction changed while saving. Refresh and try again.',
      meta: { code: 'EDIT_CONFLICT' },
    })
    expect(mocks.runTransaction).toHaveBeenCalledTimes(3)
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('maps a row that disappears under lock to 400 Transaction not found', async () => {
    mocks.queryRaw.mockResolvedValue([])
    const response = await patch({ date: '2026-03-08T00:00:00.000Z' })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ data: null, error: 'Transaction not found' })
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.movementFindFirst).not.toHaveBeenCalled()
  })

  it('rejects unauthenticated edits without looking up a transaction', async () => {
    mocks.auth.mockResolvedValue({ userId: null })
    expect((await patch({ date: '2026-03-08T00:00:00.000Z' })).status).toBe(401)
    expect(mocks.findFirst).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('cannot persist a date on a transaction outside the owner scope', async () => {
    mocks.findFirst.mockResolvedValue(null)
    expect((await patch({ date: '2026-03-08T00:00:00.000Z' })).status).toBe(400)
    expect(mocks.findFirst.mock.calls[0][0].where.account).toEqual({ userId: 'synthetic-owner' })
    expect(mocks.update).not.toHaveBeenCalled()
    expect(storedDate).toEqual(originalDate)
  })

  it.each([{ workspaceId: 'proj-1' }, { projectId: null }, { workspaceId: null, projectId: 'other' },
    { notes: 'Mixed', projectId: null, previewVersion: 'v', idempotencyKey: crypto.randomUUID() }])(
    'refuses a mixed or unconfirmed assignment, including legacy aliases: %j', async body => {
    expect((await patch(body)).status).toBe(400)
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.match).not.toHaveBeenCalled()
  })

  const confirm = (extra: Record<string, unknown>) => ({
    previewVersion: 'preview-1', idempotencyKey: crypto.randomUUID(), ...extra,
  })

  it.each([{ workspaceId: 'proj-1' }, { projectId: 'proj-1' }, { projectId: 'proj-1', workspaceId: 'proj-1' }])(
    'normalizes the assignment alias %j to canonical projectId before commit',
    async extra => {
      const response = await patch(confirm(extra))
      expect(response.status).toBe(200)
      const input = mocks.commit.mock.calls[0][3]
      expect(input).toMatchObject({ projectId: 'proj-1', previewVersion: 'preview-1' })
      expect(input).not.toHaveProperty('workspaceId')
      expect(mocks.update).not.toHaveBeenCalled()
    },
  )

  it('preserves an explicit workspaceId null as a clear', async () => {
    expect((await patch(confirm({ workspaceId: null }))).status).toBe(200)
    expect(mocks.commit.mock.calls[0][3]).toMatchObject({ projectId: null })
  })

  it('rejects conflicting assignment aliases before commit', async () => {
    const response = await patch(confirm({ projectId: 'proj-1', workspaceId: 'other' }))
    expect(response.status).toBe(400)
    expect(mocks.commit).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('emits dual workspace fields on an ordinary edit', async () => {
    mocks.update.mockResolvedValueOnce({
      id: 'synthetic-row', date: storedDate, projectId: 'proj-1', project: { id: 'proj-1', name: 'Client A', userId: 'synthetic-owner' },
    })
    const response = await patch({ notes: 'Synthetic note' })
    expect(response.status).toBe(200)
    await expect(response.clone().json()).resolves.toMatchObject({
      data: { projectId: 'proj-1', workspaceId: 'proj-1', workspace: { id: 'proj-1' } },
    })
  })

  it('nulls a foreign relation on an ordinary edit without disclosing it', async () => {
    mocks.update.mockResolvedValueOnce({
      id: 'synthetic-row', date: storedDate, projectId: 'proj-foreign',
      project: { id: 'proj-foreign', name: 'Victim Secret', userId: 'other-owner' },
    })
    const response = await patch({ notes: 'Synthetic note' })
    const json = await response.json()
    expect(response.status).toBe(200)
    expect(json.data).toMatchObject({ projectId: null, workspaceId: null, project: null, workspace: null })
    expect(JSON.stringify(json)).not.toContain('Victim Secret')
    expect(JSON.stringify(json)).not.toContain('proj-foreign')
  })
})

describe('DELETE transaction via the shared delete service', () => {
  const del = () => DELETE(new Request('http://localhost/api/transactions/synthetic-row', { method: 'DELETE' }), {
    params: Promise.resolve({ id: 'synthetic-row' }),
  })

  it('returns the legacy 200 { deleted: true } and skips cascade confirmation', async () => {
    const response = await del()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { deleted: true }, error: null })
    expect(mocks.deleteOwnedTransactions).toHaveBeenCalledWith(
      expect.anything(), 'synthetic-owner', ['synthetic-row'], false,
    )
  })

  it("preserves the legacy 400 'Transaction not found' for a missing/foreign row", async () => {
    mocks.deleteOwnedTransactions.mockResolvedValue({
      ok: false,
      code: 'BULK_DELETE_BLOCKED',
      blockers: [{ id: 'synthetic-row', code: 'NOT_FOUND', message: 'Transaction not found or no longer exists.' }],
    })

    const response = await del()

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ data: null, error: 'Transaction not found' })
  })

  it.each([
    ['LINKED_BILL', 'Linked to a bill. Unlink or correct the bill first.'],
    ['LINKED_INVOICE_PAYMENT', 'Linked to an active invoice payment. Void the payment first.'],
    ['LINKED_DEPOSIT', 'Linked to a security deposit event.'],
    ['LINKED_MOVEMENT_MATCH', 'Part of a saved transfer or card-settlement match in Tax Close.'],
    ['LINKED_ALLOCATION', 'Has an active Tax Close allocation.'],
    ['LINKED_STATEMENT_LINE', 'Linked to a Tax Close statement line.'],
    ['LINKED_TIMING_ITEM', 'Referenced by a Tax Close timing item.'],
    ['LINKED_FIXED_ASSET', 'Linked to a fixed asset record.'],
    ['LINKED_ESCROW', 'Has split lines tied to an escrow reserve entry.'],
    ['LINKED_MAINTENANCE', 'Linked to a maintenance request.'],
    ['LINKED_PENDING_CHANGE', 'Has a pending property reassignment.'],
  ])('returns 409 with the blocker message and code for %s', async (code, message) => {
    const blockers = [{ id: 'synthetic-row', code, message }]
    mocks.deleteOwnedTransactions.mockResolvedValue({ ok: false, code: 'BULK_DELETE_BLOCKED', blockers })

    const response = await del()
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json).toEqual({ data: { blockers }, error: message, meta: { code } })
  })

  it('returns 409 PERIOD_LOCKED with the dated blocker', async () => {
    const message = 'The bookkeeping period for 2026-01-31 is locked. Review the lock in the Tax Hub (/tax#period-lock) before changing this row.'
    const blockers = [{ id: 'synthetic-row', code: 'PERIOD_LOCKED', date: '2026-01-31', message }]
    mocks.deleteOwnedTransactions.mockResolvedValue({ ok: false, code: 'BULK_DELETE_BLOCKED', blockers })

    const response = await del()
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json).toEqual({ data: { blockers }, error: message, meta: { code: 'PERIOD_LOCKED' } })
  })

  it('maps a DB period-lock trigger error into the same 409 blocker envelope', async () => {
    mocks.deleteOwnedTransactions.mockRejectedValue(new Error('PERIOD_LOCKED:2026-01-31'))

    const response = await del()
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.meta).toEqual({ code: 'PERIOD_LOCKED' })
    expect(json.data.blockers).toEqual([expect.objectContaining({ id: 'synthetic-row', code: 'PERIOD_LOCKED', date: '2026-01-31' })])
  })

  it('maps an exhausted P2034 into a 409 instead of a 500', async () => {
    mocks.deleteOwnedTransactions.mockRejectedValue(
      Object.assign(new Error('serialization failure'), { code: 'P2034' }),
    )

    const response = await del()
    const json = await response.json()

    expect(response.status).toBe(409)
    expect(json.data).toEqual({ blockers: [] })
    expect(json.meta).toEqual({ code: 'BULK_DELETE_BLOCKED' })
  })

  it('rejects unauthenticated deletes without calling the service', async () => {
    mocks.auth.mockResolvedValue({ userId: null })

    expect((await del()).status).toBe(401)
    expect(mocks.deleteOwnedTransactions).not.toHaveBeenCalled()
  })
})
