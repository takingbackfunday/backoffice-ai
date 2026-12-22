import { describe, expect, it, vi } from 'vitest'
import { centsToString } from '@/lib/tax-close/types'
import { EscrowServiceError, createEscrowService, recordSplitContributions, serializeEscrowEntry } from './escrow-service'

const day = (value: string) => new Date(`${value}T00:00:00Z`)

type FakeEntry = {
  id: string; userId: string; debtId: string; projectId: string | null
  date: Date; kind: string; amount: string; currency: string
  sourceSplitId: string | null; evidence: string | null; provenance: string
  createdAt: Date; updatedAt: Date
}

function entryRow(overrides: Partial<FakeEntry> = {}): FakeEntry {
  return {
    id: 'entry-1', userId: 'owner', debtId: 'debt-1', projectId: 'prop-1',
    date: day('2026-04-01'), kind: 'TAX_DISBURSEMENT', amount: '600.00', currency: 'USD',
    sourceSplitId: null, evidence: 'Servicer statement', provenance: 'APP',
    createdAt: day('2026-04-02'), updatedAt: day('2026-04-02'),
    ...overrides,
  }
}

type FakeAnchor = {
  id: string; userId: string; debtId: string
  date: Date; balance: string; evidence: string | null
  createdAt: Date; updatedAt: Date
}

function anchorRow(overrides: Partial<FakeAnchor> = {}): FakeAnchor {
  return {
    id: 'anchor-1', userId: 'owner', debtId: 'debt-1',
    date: day('2026-04-01'), balance: '400.00', evidence: 'Servicer statement',
    createdAt: day('2026-04-02'), updatedAt: day('2026-04-02'),
    ...overrides,
  }
}

function fakeDb(overrides: {
  lockThrough?: string | null
  entries?: FakeEntry[]
  anchors?: FakeAnchor[]
  debts?: string[]
  projects?: string[]
  debtProjectId?: string | null
} = {}) {
  const state = {
    lockThrough: overrides.lockThrough ?? null,
    entries: [...(overrides.entries ?? [])] as FakeEntry[],
    anchors: [...(overrides.anchors ?? [])] as FakeAnchor[],
    debts: new Set(overrides.debts ?? ['debt-1']),
    projects: new Set(overrides.projects ?? ['prop-1']),
    debtProjectId: overrides.debtProjectId === undefined ? 'prop-1' : overrides.debtProjectId,
    seq: 0,
  }
  const tx = {
    periodLock: {
      findUnique: vi.fn(async () => state.lockThrough ? { lockedThroughDate: day(state.lockThrough) } : null),
    },
    debt: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) =>
        state.debts.has(where.id) ? { id: where.id, creditor: 'Big Bank', projectId: state.debtProjectId, currency: 'USD' } : null),
    },
    project: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
        state.projects.has(where.id) ? { id: where.id } : null),
      findMany: vi.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.filter(id => state.projects.has(id)).map(id => ({ id }))),
    },
    escrowEntry: {
      findMany: vi.fn(async ({ where }: { where: { userId?: string; debtId?: string; projectId?: string | null } }) =>
        state.entries.filter(row =>
          (!where.userId || row.userId === where.userId) &&
          (!where.debtId || row.debtId === where.debtId) &&
          (where.projectId === undefined || row.projectId === where.projectId))),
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
          projectId: (data.projectId as string | null) ?? null,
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
    escrowBalanceAnchor: {
      findMany: vi.fn(async ({ where }: { where: { userId?: string; debtId?: string } }) =>
        state.anchors.filter(row =>
          (!where.userId || row.userId === where.userId) &&
          (!where.debtId || row.debtId === where.debtId))),
      findFirst: vi.fn(async ({ where }: { where: { id?: string; debtId?: string; userId?: string } }) =>
        state.anchors.find(row =>
          (!where.id || row.id === where.id) &&
          (!where.debtId || row.debtId === where.debtId) &&
          (!where.userId || row.userId === where.userId)) ?? null),
      upsert: vi.fn(async ({ where, create, update }: {
        where: { debtId_date: { debtId: string; date: Date } }
        create: Record<string, unknown>
        update: Record<string, unknown>
      }) => {
        const { debtId, date } = where.debtId_date
        const dayOf = (value: Date) => value.toISOString().slice(0, 10)
        const existing = state.anchors.find(row => row.debtId === debtId && dayOf(row.date) === dayOf(date))
        if (existing) {
          existing.balance = update.balance as string
          existing.evidence = (update.evidence as string | null) ?? null
          return existing
        }
        state.seq += 1
        const row = anchorRow({
          id: `anchor-new-${state.seq}`,
          userId: create.userId as string,
          debtId: create.debtId as string,
          date: create.date as Date,
          balance: create.balance as string,
          evidence: (create.evidence as string | null) ?? null,
        })
        state.anchors.push(row)
        return row
      }),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        state.anchors = state.anchors.filter(row => row.id !== where.id)
        return anchorRow()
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

describe('escrow balance anchors (ES-R4)', () => {
  it('upserts per debt+date: re-recording the same date corrects the stated balance', async () => {
    const { db, state } = fakeDb()
    const service = createEscrowService(db)
    const created = await service.upsertEscrowAnchor('owner', 'debt-1', {
      date: '2026-04-01', balanceCents: 40_000, evidence: '  Servicer stmt  ',
    })
    expect(created).toMatchObject({
      debtId: 'debt-1', date: '2026-04-01', balanceCents: 40_000, balance: '400.00', evidence: 'Servicer stmt',
    })
    const corrected = await service.upsertEscrowAnchor('owner', 'debt-1', {
      date: '2026-04-01', balanceCents: 39_500,
    })
    expect(corrected.id).toBe(created.id)
    expect(corrected.balanceCents).toBe(39_500)
    expect(state.anchors).toHaveLength(1)
    await expect(service.listEscrowAnchors('owner', 'debt-1')).resolves.toMatchObject([
      { id: created.id, balanceCents: 39_500 },
    ])
  })

  it('refuses foreign debts, bad dates and locked dates; deletes owned anchors only', async () => {
    const seeded = anchorRow({ id: 'anchor-1' })
    const { db, state } = fakeDb({ anchors: [seeded] })
    const service = createEscrowService(db)
    await expect(service.upsertEscrowAnchor('owner', 'foreign-debt', {
      date: '2026-04-01', balanceCents: 1,
    })).rejects.toMatchObject({ status: 404 })
    await expect(service.upsertEscrowAnchor('owner', 'debt-1', {
      date: '2026-13-01', balanceCents: 1,
    })).rejects.toThrow(/valid YYYY-MM-DD/)
    await expect(service.deleteEscrowAnchor('owner', 'debt-1', 'missing')).rejects.toMatchObject({ status: 404 })
    await expect(service.deleteEscrowAnchor('owner', 'debt-1', 'anchor-1')).resolves.toEqual({ id: 'anchor-1', deleted: true })
    expect(state.anchors).toHaveLength(0)

    const locked = createEscrowService(fakeDb({ lockThrough: '2026-12-31' }).db)
    await expect(locked.upsertEscrowAnchor('owner', 'debt-1', {
      date: '2026-04-01', balanceCents: 1,
    })).rejects.toThrow(/PERIOD_LOCKED|locked/i)
  })

  it('rollforward attaches anchor comparisons as of the tax-year end', async () => {
    const entries = [
      entryRow({ id: 'open', date: day('2025-12-01'), kind: 'OPENING_BALANCE', amount: '1000.00' }),
      entryRow({ id: 'tax', date: day('2026-04-01'), kind: 'TAX_DISBURSEMENT', amount: '600.00' }),
    ]
    const anchors = [
      anchorRow({ id: 'a-match', date: day('2026-12-31'), balance: '400.00' }),
      anchorRow({ id: 'a-next-year', date: day('2027-06-30'), balance: '1.00' }),
    ]
    const { db } = fakeDb({ entries, anchors })
    const roll = await createEscrowService(db).getEscrowRollforward('owner', 'debt-1', 2026)
    expect(roll.anchors).toHaveLength(2)
    expect(roll.anchorComparisons).toEqual([
      expect.objectContaining({
        anchorId: 'a-match', servicerBalanceCents: 40_000, computedBalanceCents: 40_000, mismatchCents: 0, matches: true,
      }),
    ])
    expect(roll.latestAnchorComparison).toMatchObject({ anchorId: 'a-match', matches: true })
  })
})

describe('live project-link masking (B5)', () => {
  const foreignProjectId = 'foreign-prop-secret'

  it('serializeEscrowEntry masks unowned projects', () => {
    const row = entryRow({ projectId: foreignProjectId }) as never
    expect(serializeEscrowEntry(row, new Set<string>()).workspaceId).toBeNull()
    expect(serializeEscrowEntry(row, new Set([foreignProjectId])).workspaceId).toBe(foreignProjectId)
    expect(serializeEscrowEntry(entryRow({ projectId: null }) as never, new Set<string>()).workspaceId).toBeNull()
  })

  it('listEscrowEntries nulls foreign project links and preserves owned ones, without rewriting stored rows', async () => {
    const owned = entryRow({ id: 'owned-entry', projectId: 'prop-1' })
    const foreign = entryRow({ id: 'foreign-entry', projectId: foreignProjectId, date: day('2026-05-01') })
    const { db, state } = fakeDb({ entries: [owned, foreign] })
    const listed = await createEscrowService(db).listEscrowEntries('owner', { debtId: 'debt-1' })
    expect(listed.find(entry => entry.id === 'owned-entry')?.workspaceId).toBe('prop-1')
    expect(listed.find(entry => entry.id === 'foreign-entry')?.workspaceId).toBeNull()
    expect(JSON.stringify(listed)).not.toContain(foreignProjectId)
    expect(state.entries.find(entry => entry.id === 'foreign-entry')?.projectId).toBe(foreignProjectId)
  })

  it('rollforward masks the debt and entry project links in the live DTO while keeping totals', async () => {
    const entries = [
      entryRow({ id: 'open', projectId: foreignProjectId, date: day('2025-12-01'), kind: 'OPENING_BALANCE', amount: '1000.00' }),
    ]
    const { db } = fakeDb({ entries, debtProjectId: foreignProjectId })
    const roll = await createEscrowService(db).getEscrowRollforward('owner', 'debt-1', 2026)
    expect(roll.workspaceId).toBeNull()
    expect(roll.entries[0].workspaceId).toBeNull()
    expect(roll.openingCents).toBe(100_000)
    expect(JSON.stringify(roll)).not.toContain(foreignProjectId)
  })

  it('rollforward preserves owned debt and entry project links', async () => {
    const entries = [entryRow({ id: 'open', projectId: 'prop-1', date: day('2025-12-01'), kind: 'OPENING_BALANCE', amount: '1000.00' })]
    const { db } = fakeDb({ entries })
    const roll = await createEscrowService(db).getEscrowRollforward('owner', 'debt-1', 2026)
    expect(roll.workspaceId).toBe('prop-1')
    expect(roll.entries[0].workspaceId).toBe('prop-1')
  })

  it('creating an entry that inherits a foreign debt project still fails closed', async () => {
    const { db } = fakeDb({ debtProjectId: foreignProjectId })
    await expect(createEscrowService(db).createEscrowEntry('owner', 'debt-1', {
      date: '2026-04-01', kind: 'TAX_DISBURSEMENT', amountCents: 100,
    })).rejects.toMatchObject({ status: 404 })
  })
})
