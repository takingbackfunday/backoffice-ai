import { describe, expect, it, vi } from 'vitest'
import { centsToString } from '@/lib/tax-close/types'
import { EscrowServiceError, createEscrowService, recordSplitContributions } from './escrow-service'

const day = (value: string) => new Date(`${value}T00:00:00Z`)

type FakeEntry = {
  id: string; userId: string; debtId: string; workspaceId: string | null
  date: Date; kind: string; amount: string; currency: string
  sourceSplitId: string | null; evidence: string | null; provenance: string
  createdAt: Date; updatedAt: Date
}

function entryRow(overrides: Partial<FakeEntry> = {}): FakeEntry {
  return {
    id: 'entry-1', userId: 'owner', debtId: 'debt-1', workspaceId: 'prop-1',
    date: day('2026-04-01'), kind: 'TAX_DISBURSEMENT', amount: '600.00', currency: 'USD',
    sourceSplitId: null, evidence: 'Servicer statement', provenance: 'APP',
    createdAt: day('2026-04-02'), updatedAt: day('2026-04-02'),
    ...overrides,
  }
}

function fakeDb(overrides: {
  lockThrough?: string | null
  entries?: FakeEntry[]
  debts?: string[]
  workspaces?: string[]
} = {}) {
  const state = {
    lockThrough: overrides.lockThrough ?? null,
    entries: [...(overrides.entries ?? [])] as FakeEntry[],
    debts: new Set(overrides.debts ?? ['debt-1']),
    workspaces: new Set(overrides.workspaces ?? ['prop-1']),
    seq: 0,
  }
  const tx = {
    periodLock: {
      findUnique: vi.fn(async () => state.lockThrough ? { lockedThroughDate: day(state.lockThrough) } : null),
    },
    debt: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) =>
        state.debts.has(where.id) ? { id: where.id, creditor: 'Big Bank', workspaceId: 'prop-1', currency: 'USD' } : null),
    },
    workspace: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
        state.workspaces.has(where.id) ? { id: where.id } : null),
    },
    escrowEntry: {
      findMany: vi.fn(async ({ where }: { where: { userId?: string; debtId?: string; workspaceId?: string | null } }) =>
        state.entries.filter(row =>
          (!where.userId || row.userId === where.userId) &&
          (!where.debtId || row.debtId === where.debtId) &&
          (where.workspaceId === undefined || row.workspaceId === where.workspaceId))),
      findFirst: vi.fn(async ({ where }: { where: { id?: string; debtId?: string; userId?: string } }) =>
        state.entries.find(row =>
          (!where.id || row.id === where.id) &&
          (!where.debtId || row.debtId === where.debtId) &&
          (!where.userId || row.userId === where.userId)) ?? null),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        state.seq += 1
        const row = entryRow({
          id: `entry-new-${state.seq}`,
          userId: data.userId as string,
          debtId: data.debtId as string,
          workspaceId: (data.workspaceId as string | null) ?? null,
          date: data.date as Date,
          kind: data.kind as string,
          amount: data.amount as string,
          currency: (data.currency as string) ?? 'USD',
          sourceSplitId: (data.sourceSplitId as string | null) ?? null,
          evidence: (data.evidence as string | null) ?? null,
          provenance: (data.provenance as string) ?? 'APP',
        })
        state.entries.push(row)
        return row
      }),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        state.entries = state.entries.filter(row => row.id !== where.id)
        return entryRow()
      }),
    },
  }
  const db = { $transaction: vi.fn(async (run: (client: unknown) => Promise<unknown>) => run(tx)) }
  return { db: db as never, tx, state }
}

describe('escrow entry CRUD', () => {
  it('creates a disbursement with the debt workspace default and serialized cents', async () => {
    const { db, state } = fakeDb()
    const service = createEscrowService(db)
    const created = await service.createEscrowEntry('owner', 'debt-1', {
      date: '2026-04-01', kind: 'TAX_DISBURSEMENT', amountCents: 60_000, evidence: '  Servicer stmt  ',
    })
    expect(created).toMatchObject({
      debtId: 'debt-1', workspaceId: 'prop-1', date: '2026-04-01', kind: 'TAX_DISBURSEMENT',
      amountCents: 60_000, amount: '600.00', sourceSplitId: null, provenance: 'APP', evidence: 'Servicer stmt',
    })
    expect(state.entries).toHaveLength(1)
  })

  it('refuses zero magnitudes, zero adjustments, bad dates and foreign debt/workspace', async () => {
    const { db } = fakeDb()
    const service = createEscrowService(db)
    await expect(service.createEscrowEntry('owner', 'debt-1', {
      date: '2026-04-01', kind: 'CONTRIBUTION', amountCents: 0,
    })).rejects.toThrowError(EscrowServiceError)
    await expect(service.createEscrowEntry('owner', 'debt-1', {
      date: '2026-04-01', kind: 'ADJUSTMENT', amountCents: 0,
    })).rejects.toThrow(/non-zero/)
    await expect(service.createEscrowEntry('owner', 'debt-1', {
      date: '2026-13-01', kind: 'CONTRIBUTION', amountCents: 100,
    })).rejects.toThrow(/valid YYYY-MM-DD/)
    await expect(service.createEscrowEntry('owner', 'foreign-debt', {
      date: '2026-04-01', kind: 'CONTRIBUTION', amountCents: 100,
    })).rejects.toMatchObject({ status: 404 })
    await expect(service.createEscrowEntry('owner', 'debt-1', {
      workspaceId: 'foreign-ws', date: '2026-04-01', kind: 'CONTRIBUTION', amountCents: 100,
    })).rejects.toMatchObject({ status: 404 })
  })

  it('refuses creating on a locked date', async () => {
    const { db } = fakeDb({ lockThrough: '2026-12-31' })
    const service = createEscrowService(db)
    await expect(service.createEscrowEntry('owner', 'debt-1', {
      date: '2026-04-01', kind: 'TAX_DISBURSEMENT', amountCents: 100,
    })).rejects.toThrow(/PERIOD_LOCKED|locked/i)
  })

  it('deletes manual entries but refuses split-linked ones', async () => {
    const manual = entryRow({ id: 'manual-1' })
    const linked = entryRow({ id: 'linked-1', kind: 'CONTRIBUTION', amount: '200.00', sourceSplitId: 'split-9', provenance: 'SPLIT_APPLY' })
    const { db, state } = fakeDb({ entries: [manual, linked] })
    const service = createEscrowService(db)
    await expect(service.deleteEscrowEntry('owner', 'debt-1', 'linked-1')).rejects.toMatchObject({ status: 409 })
    await expect(service.deleteEscrowEntry('owner', 'debt-1', 'missing')).rejects.toMatchObject({ status: 404 })
    await expect(service.deleteEscrowEntry('owner', 'debt-1', 'manual-1')).resolves.toEqual({ id: 'manual-1', deleted: true })
    expect(state.entries.map(row => row.id)).toEqual(['linked-1'])
  })
})

describe('rollforward + split contributions', () => {
  it('summarizes a calendar year from stored entries', async () => {
    const entries = [
      entryRow({ id: 'open', date: day('2025-12-01'), kind: 'OPENING_BALANCE', amount: '1000.00' }),
      entryRow({ id: 'c1', date: day('2026-01-15'), kind: 'CONTRIBUTION', amount: '200.00', provenance: 'SPLIT_APPLY', sourceSplitId: 'split-1' }),
      entryRow({ id: 'tax', date: day('2026-04-01'), kind: 'TAX_DISBURSEMENT', amount: '600.00' }),
    ]
    const { db } = fakeDb({ entries })
    const service = createEscrowService(db)
    const roll = await service.getEscrowRollforward('owner', 'debt-1', 2026)
    expect(roll).toMatchObject({
      openingCents: 100_000, increasesCents: 20_000, disbursementsCents: 60_000,
      closingCents: 60_000, negativeClosing: false, debtLabel: 'Big Bank',
    })
    expect(roll.entries).toHaveLength(3)
  })

  it('recordSplitContributions writes SPLIT_APPLY contributions and refuses zero amounts', async () => {
    const { tx, state } = fakeDb()
    const created = await recordSplitContributions(tx as never, 'owner', {
      debtId: 'debt-1', workspaceId: 'prop-1', date: '2026-01-15', currency: 'USD',
      contributions: [{ sourceSplitId: 'split-1', amountCents: 20_000 }],
    })
    expect(created).toHaveLength(1)
    expect(state.entries[0]).toMatchObject({
      kind: 'CONTRIBUTION', provenance: 'SPLIT_APPLY', sourceSplitId: 'split-1', amount: centsToString(20_000),
    })
    await expect(recordSplitContributions(tx as never, 'owner', {
      debtId: 'debt-1', workspaceId: null, date: '2026-01-15', currency: 'USD',
      contributions: [{ sourceSplitId: 'split-2', amountCents: 0 }],
    })).rejects.toThrow(/must be positive/)
  })
})
