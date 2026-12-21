import { describe, expect, it, vi } from 'vitest'
import { money } from '@/lib/money'
import { createFixedAssetService } from './service'

const day = (value: string) => new Date(`${value}T00:00:00Z`)

/** Minimal stored-row shape for the serializer. */
function assetRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'asset-1', userId: 'owner', projectId: 'prop-1', name: 'Building',
    assetClass: 'RESIDENTIAL_RENTAL_BUILDING', method: 'SL', convention: 'MID_MONTH',
    recoveryMonths: 330, currency: 'USD', placedInServiceDate: day('2025-01-15'),
    costBasis: money('275000.00'), bonusPct: 0, section179: money('0'),
    electionSource: null, priorAccumulatedDepreciation: money('0'), priorAsOfDate: null,
    disposedDate: null, saleProceeds: null, provenance: 'APP', evidence: null,
    createdAt: day('2025-01-16'), updatedAt: day('2025-01-16'),
    ...overrides,
  }
}

function fakeDb(overrides: {
  lockThrough?: string | null
  projects?: string[]
  asset?: unknown
  entries?: unknown[]
  sources?: unknown[]
  category?: unknown
  transactions?: unknown[]
  matched?: unknown
  balanceItems?: unknown[]
  sameYearAssets?: unknown[]
  assets?: unknown[]
} = {}) {
  const state = {
    lockThrough: overrides.lockThrough ?? null,
    projects: new Set(overrides.projects ?? ['prop-1']),
    asset: overrides.asset === undefined ? assetRow() : overrides.asset,
    assets: overrides.assets,
    entries: overrides.entries ?? [] as unknown[],
    sources: overrides.sources ?? [] as unknown[],
    category: overrides.category ?? { id: 'cat-capital', statementRole: 'CAPITAL_PURCHASE' },
    transactions: overrides.transactions ?? [] as unknown[],
    matched: overrides.matched ?? null,
    balanceItems: overrides.balanceItems ?? [] as unknown[],
    sameYearAssets: overrides.sameYearAssets ?? [] as unknown[],
  }
  const tx = {
    periodLock: {
      findUnique: vi.fn(async () => state.lockThrough ? { lockedThroughDate: day(state.lockThrough) } : null),
    },
    project: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) =>
        state.projects.has(where.id) ? { id: where.id, name: 'Maple House' } : null),
      findMany: vi.fn(async ({ where }: { where?: { id?: string | { in: string[] } } } = {}) => {
        const wanted = typeof where?.id === 'string' ? [where.id] : where?.id?.in ?? [...state.projects]
        return wanted.filter(id => state.projects.has(id)).map(id => ({ id, name: 'Maple House' }))
      }),
    },
    fixedAsset: {
      findFirst: vi.fn(async ({ where }: { where: { id?: string; userId?: string; projectId?: string | null } }) => {
        const row = state.asset as Record<string, unknown> | null
        if (!row) return null
        if (where.id && row.id !== where.id) return null
        if (where.projectId !== undefined && row.projectId !== where.projectId) return null
        return row
      }),
      findMany: vi.fn(async (args: { select?: unknown; where?: { projectId?: string | null; project?: { userId: string } } }) => {
        if (args?.select) return state.sameYearAssets
        const rows = (state.assets ?? [state.asset]) as Record<string, unknown>[]
        const { projectId, project } = args?.where ?? {}
        return rows.filter(row =>
          (projectId === undefined || row.projectId === projectId) &&
          (!project || (typeof row.projectId === 'string' && state.projects.has(row.projectId))))
      }),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => assetRow({
        id: 'asset-new', name: data.name, projectId: data.projectId ?? null,
        assetClass: data.assetClass, method: data.method, convention: data.convention,
        recoveryMonths: data.recoveryMonths ?? null, currency: data.currency ?? 'USD',
        placedInServiceDate: data.placedInServiceDate, costBasis: money(String(data.costBasis)),
        bonusPct: data.bonusPct ?? 0, section179: money(String(data.section179 ?? '0')),
        electionSource: data.electionSource ?? null,
        priorAccumulatedDepreciation: money(String(data.priorAccumulatedDepreciation ?? '0')),
        priorAsOfDate: data.priorAsOfDate ?? null, provenance: data.provenance, evidence: data.evidence ?? null,
      })),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => assetRow({
        ...(state.asset as Record<string, unknown>),
        ...(data.projectId !== undefined ? { projectId: data.projectId } : {}),
        ...(data.placedInServiceDate ? { placedInServiceDate: data.placedInServiceDate } : {}),
        ...(data.name ? { name: data.name } : {}),
        ...(data.disposedDate !== undefined ? { disposedDate: data.disposedDate } : {}),
        ...(data.saleProceeds !== undefined ? { saleProceeds: data.saleProceeds ? money(String(data.saleProceeds)) : null } : {}),
      })),
      delete: vi.fn(async () => ({})),
    },
    fixedAssetSource: {
      findMany: vi.fn(async () => state.sources),
      createMany: vi.fn(async () => ({ count: state.sources.length })),
    },
    depreciationEntry: {
      findFirst: vi.fn(async () => state.entries[0] ?? null),
      findMany: vi.fn(async () => state.entries),
      createMany: vi.fn(async () => ({ count: 0 })),
    },
    category: { findFirst: vi.fn(async () => state.category) },
    transaction: {
      findMany: vi.fn(async () => state.transactions),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    transactionSplit: { updateMany: vi.fn(async () => ({ count: 1 })) },
    movementMatch: { findFirst: vi.fn(async () => state.matched) },
    balanceItem: { findMany: vi.fn(async () => state.balanceItems) },
  }
  const db = { $transaction: vi.fn(async (run: (client: unknown) => Promise<unknown>) => run(tx)) }
  return { db: db as never, tx, state }
}

const baseInput = {
  name: 'Roof', assetClass: 'RESIDENTIAL_RENTAL_BUILDING' as const,
  placedInServiceDate: '2025-01-15', costBasisCents: 27_500_000,
}

describe('fixed asset CRUD + config resolution', () => {
  it('resolves class defaults and stores cumulative election fields', async () => {
    const { db, tx } = fakeDb()
    const service = createFixedAssetService(db)
    const created = await service.createFixedAsset('owner', baseInput)
    expect(created).toMatchObject({ method: 'SL', convention: 'MID_MONTH', recoveryMonths: 330, costBasisCents: 27_500_000 })
    expect(tx.fixedAsset.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ provenance: 'APP', projectId: null }),
    }))
  })

  it('fails closed on OTHER without recovery, LAND on DB, and foreign workspaces', async () => {
    const { db } = fakeDb()
    const service = createFixedAssetService(db)
    await expect(service.createFixedAsset('owner', { ...baseInput, assetClass: 'OTHER' }))
      .rejects.toMatchObject({ status: 400 })
    await expect(service.createFixedAsset('owner', { ...baseInput, assetClass: 'LAND', method: 'DB200' }))
      .rejects.toMatchObject({ status: 400 })
    await expect(service.createFixedAsset('owner', { ...baseInput, workspaceId: 'foreign' }))
      .rejects.toMatchObject({ status: 404 })
    await expect(service.createFixedAsset('owner', { ...baseInput, priorAccumulatedDepreciationCents: 27_500_001 }))
      .rejects.toMatchObject({ status: 400 })
  })

  it('blocks creation in a locked period but allows name-only edits on locked assets', async () => {
    const { db } = fakeDb({ lockThrough: '2025-12-31' })
    const service = createFixedAssetService(db)
    await expect(service.createFixedAsset('owner', baseInput)).rejects.toMatchObject({ status: 409 })
    const updated = await service.updateFixedAsset('owner', 'asset-1', { name: 'Renamed' })
    expect(updated.name).toBe('Renamed')
    await expect(service.updateFixedAsset('owner', 'asset-1', { costBasisCents: 100 }))
      .rejects.toMatchObject({ status: 409 })
  })

  it('re-derives method/convention/recovery when the asset class changes', async () => {
    const land = assetRow({ assetClass: 'LAND', method: 'NONE', convention: 'NONE', recoveryMonths: null })
    const { db, tx } = fakeDb({ asset: land })
    const service = createFixedAssetService(db)
    await service.updateFixedAsset('owner', 'asset-1', { assetClass: 'RESIDENTIAL_RENTAL_BUILDING' })
    expect(tx.fixedAsset.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ method: 'SL', convention: 'MID_MONTH', recoveryMonths: 330 }),
    }))
    // OTHER after a class change still fails closed without an explicit recovery period.
    await expect(service.updateFixedAsset('owner', 'asset-1', { assetClass: 'OTHER' }))
      .rejects.toMatchObject({ status: 400 })
  })

  it('refuses basis changes once entries are posted', async () => {
    const { db } = fakeDb({ entries: [{ id: 'e1', month: '2025-01', amount: money('10.00') }] })
    const service = createFixedAssetService(db)
    await expect(service.updateFixedAsset('owner', 'asset-1', { costBasisCents: 100 }))
      .rejects.toMatchObject({ status: 409, code: 'FIXED_ASSET_HAS_ENTRIES' })
  })
})

describe('promoteLinesToFixedAsset', () => {
  const outflowTx = (over: Record<string, unknown> = {}) => ({
    id: 'tx-1', date: day('2025-03-01'), amount: money('-5000.00'), projectId: 'prop-1',
    splitRevision: 2, account: { currency: 'USD' }, splits: [], ...over,
  })

  it('capitalizes an unsplit outflow, reclassifies it, and derives cost/workspace/placed date', async () => {
    const { db, tx } = fakeDb({ transactions: [outflowTx()] })
    const service = createFixedAssetService(db)
    const result = await service.promoteLinesToFixedAsset('owner', {
      lines: [{ transactionId: 'tx-1' }],
      capitalPurchaseCategoryId: 'cat-capital',
      asset: { name: 'Roof', assetClass: 'RESIDENTIAL_RENTAL_BUILDING' },
      expectedSplitRevisions: { 'tx-1': 2 },
    })
    expect(result.totalCostCents).toBe(500_000)
    expect(result.asset).toMatchObject({ placedInServiceDate: '2025-03-01', workspaceId: 'prop-1' })
    expect(tx.fixedAssetSource.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ lineKey: 'tx-1', amount: '5000.00' })],
    }))
    expect(tx.transaction.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ categoryId: 'cat-capital', category: null }),
    }))
  })

  it('promotes a split line only (lineKey with split id) and bumps the parent revision once', async () => {
    const splitTx = outflowTx({
      splits: [
        { id: 'split-1', amount: money('-3000.00'), projectId: 'prop-1' },
        { id: 'split-2', amount: money('-2000.00'), projectId: 'prop-1' },
      ],
    })
    const { db, tx } = fakeDb({ transactions: [splitTx] })
    const service = createFixedAssetService(db)
    const result = await service.promoteLinesToFixedAsset('owner', {
      lines: [{ transactionId: 'tx-1', splitId: 'split-1' }],
      capitalPurchaseCategoryId: 'cat-capital',
      asset: { name: 'HVAC', assetClass: 'OFFICE_EQUIPMENT' },
    })
    expect(result.totalCostCents).toBe(300_000)
    expect(tx.transactionSplit.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'split-1' }), data: { categoryId: 'cat-capital' },
    }))
    expect(tx.fixedAssetSource.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: [expect.objectContaining({ lineKey: 'tx-1:split-1', splitId: 'split-1' })],
    }))
  })

  it('refuses double-promotion, wrong-role categories, CAS staleness, matched legs and inflows', async () => {
    const service1 = createFixedAssetService(fakeDb({ transactions: [outflowTx()], sources: [{ lineKey: 'tx-1' }] }).db)
    await expect(service1.promoteLinesToFixedAsset('owner', {
      lines: [{ transactionId: 'tx-1' }], capitalPurchaseCategoryId: 'cat-capital',
      asset: { name: 'Roof', assetClass: 'RESIDENTIAL_RENTAL_BUILDING' },
    })).rejects.toMatchObject({ status: 409, code: 'LINE_ALREADY_PROMOTED' })

    const wrongRole = createFixedAssetService(fakeDb({
      transactions: [outflowTx()], category: { id: 'cat-x', statementRole: null },
    }).db)
    await expect(wrongRole.promoteLinesToFixedAsset('owner', {
      lines: [{ transactionId: 'tx-1' }], capitalPurchaseCategoryId: 'cat-x',
      asset: { name: 'Roof', assetClass: 'RESIDENTIAL_RENTAL_BUILDING' },
    })).rejects.toMatchObject({ status: 400 })

    const stale = createFixedAssetService(fakeDb({ transactions: [outflowTx()] }).db)
    await expect(stale.promoteLinesToFixedAsset('owner', {
      lines: [{ transactionId: 'tx-1' }], capitalPurchaseCategoryId: 'cat-capital',
      asset: { name: 'Roof', assetClass: 'RESIDENTIAL_RENTAL_BUILDING' },
      expectedSplitRevisions: { 'tx-1': 1 },
    })).rejects.toMatchObject({ status: 409 })

    const matched = createFixedAssetService(fakeDb({ transactions: [outflowTx()], matched: { id: 'm1' } }).db)
    await expect(matched.promoteLinesToFixedAsset('owner', {
      lines: [{ transactionId: 'tx-1' }], capitalPurchaseCategoryId: 'cat-capital',
      asset: { name: 'Roof', assetClass: 'RESIDENTIAL_RENTAL_BUILDING' },
    })).rejects.toMatchObject({ status: 409, code: 'MATCHED_MOVEMENT' })

    const inflow = createFixedAssetService(fakeDb({ transactions: [outflowTx({ amount: money('500.00') })] }).db)
    await expect(inflow.promoteLinesToFixedAsset('owner', {
      lines: [{ transactionId: 'tx-1' }], capitalPurchaseCategoryId: 'cat-capital',
      asset: { name: 'Roof', assetClass: 'RESIDENTIAL_RENTAL_BUILDING' },
    })).rejects.toMatchObject({ status: 400 })
  })
})

describe('postDepreciation', () => {
  it('spreads the recommended annual amount over the active months exactly', async () => {
    const { db, tx } = fakeDb()
    const service = createFixedAssetService(db)
    const result = await service.postDepreciation('owner', 'asset-1', { year: 2025 })
    // 27.5-yr SL on $275,000 placed Jan 2025: year-1 recommended = 958_333¢ (engine anchor).
    expect(result.annualAmountCents).toBe(958_333)
    expect(result.entries.reduce((sum, row) => sum + row.amountCents, 0)).toBe(958_333)
    expect(result.entries[0].month).toBe('2025-01')
    expect(tx.depreciationEntry.createMany).toHaveBeenCalled()
  })

  it('requires an amount for PREPARER postings, refuses double-posting, cap breaches and locked months', async () => {
    const { db } = fakeDb()
    const service = createFixedAssetService(db)
    await expect(service.postDepreciation('owner', 'asset-1', { year: 2025, basis: 'PREPARER' }))
      .rejects.toMatchObject({ status: 400 })
    await expect(service.postDepreciation('owner', 'asset-1', { year: 2024, basis: 'PREPARER', annualAmountCents: 100 }))
      .rejects.toMatchObject({ status: 400 })

    const posted = createFixedAssetService(fakeDb({
      entries: [{ id: 'e1', month: '2025-03', amount: money('100.00') }],
    }).db)
    await expect(posted.postDepreciation('owner', 'asset-1', { year: 2025 }))
      .rejects.toMatchObject({ status: 409 })

    const locked = createFixedAssetService(fakeDb({ lockThrough: '2025-06-30' }).db)
    await expect(locked.postDepreciation('owner', 'asset-1', { year: 2025 }))
      .rejects.toMatchObject({ status: 409 })
  })
})

describe('disposeFixedAsset', () => {
  const smallAsset = () => assetRow({
    assetClass: 'OFFICE_EQUIPMENT', method: 'DB200', convention: 'HALF_YEAR', recoveryMonths: 60,
    costBasis: money('1000.00'), placedInServiceDate: day('2024-02-01'),
  })

  it('computes gain/loss on postings to date and refuses a second disposal', async () => {
    const { db } = fakeDb({ asset: smallAsset() })
    const service = createFixedAssetService(db)
    const result = await service.disposeFixedAsset('owner', 'asset-1', {
      disposedDate: '2025-06-15', saleProceedsCents: 60_000,
    })
    // No postings: NBV $1,000, proceeds $600 -> $400 loss.
    expect(result.disposal).toMatchObject({ netBookValueCents: 100_000, gainLossCents: -40_000, gainLossKind: 'LOSS' })

    const disposed = createFixedAssetService(fakeDb({
      asset: smallAsset(), entries: [],
    }).db)
    // Mark disposed via update mock path: second service instance reads fresh row with disposedDate set.
    const already = assetRow({ ...smallAsset(), disposedDate: day('2025-06-15'), saleProceeds: money('600.00') })
    const service2 = createFixedAssetService(fakeDb({ asset: already }).db)
    await expect(service2.disposeFixedAsset('owner', 'asset-1', {
      disposedDate: '2025-07-01', saleProceedsCents: 1,
    })).rejects.toMatchObject({ status: 409, code: 'ALREADY_DISPOSED' })
    void disposed
  })

  it('posts a preparer final-year amount before computing NBV', async () => {
    const { db, tx } = fakeDb({ asset: smallAsset() })
    const service = createFixedAssetService(db)
    const result = await service.disposeFixedAsset('owner', 'asset-1', {
      disposedDate: '2025-06-15', saleProceedsCents: 60_000, finalDepreciationCents: 10_000,
    })
    expect(result.finalEntries.reduce((sum, row) => sum + row.amountCents, 0)).toBe(10_000)
    expect(result.finalEntries[0].month).toBe('2025-01')
    expect(result.finalEntries[result.finalEntries.length - 1].month).toBe('2025-06')
    expect(result.disposal).toMatchObject({ netBookValueCents: 90_000, gainLossCents: -30_000 })
    expect(tx.depreciationEntry.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.arrayContaining([expect.objectContaining({ basis: 'PREPARER' })]),
    }))
  })
})

describe('convertLegacyItems', () => {
  const legacyItems = () => [
    { id: 'i1', kind: 'FIXED_ASSET_COST', date: day('2020-01-01'), amount: money('300000.00'), currency: 'USD' },
    { id: 'i2', kind: 'IMPROVEMENTS', date: day('2021-01-01'), amount: money('100000.00'), currency: 'USD' },
    { id: 'i3', kind: 'ACCUMULATED_DEPRECIATION', date: day('2024-12-31'), amount: money('50000.00'), currency: 'USD' },
  ]

  it('splits legacy cost into land + building with verified NBV', async () => {
    const { db } = fakeDb({ balanceItems: legacyItems(), asset: null })
    const service = createFixedAssetService(db)
    const result = await service.convertLegacyItems('owner', {
      workspaceId: 'prop-1', asOfDate: '2024-12-31', landCents: 10_000_000,
    })
    expect(result).toMatchObject({
      nbvMatches: true,
      legacy: { costCents: 30_000_000, improvementsCents: 10_000_000, accumulatedDepreciationCents: 5_000_000, netBookValueCents: 35_000_000 },
      convertedNBVCents: 35_000_000,
    })
    expect(result.assets).toHaveLength(2)
    expect(result.assets.map(asset => asset.assetClass)).toEqual(['LAND', 'RESIDENTIAL_RENTAL_BUILDING'])
  })

  it('requires an explanation when an accumulated override breaks the NBV tie', async () => {
    const { db } = fakeDb({ balanceItems: legacyItems(), asset: null })
    const service = createFixedAssetService(db)
    await expect(service.convertLegacyItems('owner', {
      workspaceId: 'prop-1', asOfDate: '2024-12-31', landCents: 0, accumulatedDepreciationCents: 4_000_000,
    })).rejects.toMatchObject({ status: 400 })
    const ok = await service.convertLegacyItems('owner', {
      workspaceId: 'prop-1', asOfDate: '2024-12-31', landCents: 0,
      accumulatedDepreciationCents: 4_000_000, explanation: 'Preparer restated accumulated depreciation from Form 4562.',
    })
    expect(ok.nbvMatches).toBe(false)
    expect(ok.convertedNBVCents).toBe(36_000_000)
  })

  it('refuses re-conversion, empty legacy sets and oversized land allocations', async () => {
    const existing = createFixedAssetService(fakeDb({ balanceItems: legacyItems() }).db)
    await expect(existing.convertLegacyItems('owner', {
      workspaceId: 'prop-1', asOfDate: '2024-12-31', landCents: 0,
    })).rejects.toMatchObject({ status: 409 })

    const empty = createFixedAssetService(fakeDb({ balanceItems: [], asset: null }).db)
    await expect(empty.convertLegacyItems('owner', {
      workspaceId: 'prop-1', asOfDate: '2024-12-31', landCents: 0,
    })).rejects.toMatchObject({ status: 400 })

    const oversized = createFixedAssetService(fakeDb({ balanceItems: legacyItems(), asset: null }).db)
    await expect(oversized.convertLegacyItems('owner', {
      workspaceId: 'prop-1', asOfDate: '2024-12-31', landCents: 40_000_001,
    })).rejects.toMatchObject({ status: 400 })
  })
})

describe('previewDepreciationSchedule', () => {
  it('returns the recommended schedule and flags a Q4-heavy year for mid-quarter', async () => {
    const q4Asset = assetRow({
      assetClass: 'OFFICE_EQUIPMENT', method: 'DB200', convention: 'HALF_YEAR', recoveryMonths: 60,
      costBasis: money('6000.00'), placedInServiceDate: day('2025-11-01'),
    })
    const others = [
      { assetClass: 'OFFICE_EQUIPMENT', placedInServiceDate: day('2025-11-01'), costBasis: money('6000.00'), section179: money('0'), bonusPct: 0 },
      { assetClass: 'VEHICLE', placedInServiceDate: day('2025-02-01'), costBasis: money('4000.00'), section179: money('0'), bonusPct: 0 },
    ]
    const { db } = fakeDb({ asset: q4Asset, sameYearAssets: others })
    const service = createFixedAssetService(db)
    const preview = await service.previewDepreciationSchedule('owner', 'asset-1')
    expect(preview.schedule.disclaimer).toContain('Form 4562 governs')
    expect(preview.midQuarter).toMatchObject({ required: true, code: 'MID_QUARTER_REQUIRED' })
  })
})

describe('live foreign masking and promotion inheritance', () => {
  const outflowTx = (over: Record<string, unknown> = {}) => ({
    id: 'tx-1', date: day('2025-03-01'), amount: money('-5000.00'), projectId: 'prop-1',
    splitRevision: 2, account: { currency: 'USD' }, splits: [], ...over,
  })
  const promote = (service: ReturnType<typeof createFixedAssetService>, asset: Record<string, unknown>, lines: unknown[] = [{ transactionId: 'tx-1' }]) =>
    service.promoteLinesToFixedAsset('owner', {
      lines: lines as never,
      capitalPurchaseCategoryId: 'cat-capital',
      asset: { name: 'Roof', assetClass: 'RESIDENTIAL_RENTAL_BUILDING', ...asset } as never,
    })

  it('masks foreign project IDs in list/get/preview/update without touching evidence or stored assignment', async () => {
    const ownedRow = assetRow({ id: 'a-owned', projectId: 'prop-1', evidence: 'owned evidence', _count: { depreciationEntries: 2 } })
    const foreignRow = assetRow({ id: 'a-foreign', projectId: 'foreign-proj', evidence: 'foreign evidence text', _count: { depreciationEntries: 0 } })
    const nullRow = assetRow({ id: 'a-null', projectId: null, evidence: null, _count: { depreciationEntries: 1 } })
    const listed = createFixedAssetService(fakeDb({ assets: [ownedRow, foreignRow, nullRow] }).db)
    const rows = await listed.listFixedAssets('owner')
    expect(rows.map(row => row.workspaceId)).toEqual(['prop-1', null, null])
    expect(rows.map(row => row.evidence)).toEqual(['owned evidence', 'foreign evidence text', null])
    expect(JSON.stringify(rows)).not.toContain('foreign-proj')
    // A specific non-null filter is scoped by the project relation's owner, so foreign links cannot match.
    expect(await listed.listFixedAssets('owner', 'foreign-proj')).toEqual([])
    expect((await listed.listFixedAssets('owner', 'prop-1')).map(row => row.id)).toEqual(['a-owned'])
    expect((await listed.listFixedAssets('owner', null)).map(row => row.id)).toEqual(['a-null'])

    const detailed = {
      ...assetRow({ projectId: 'foreign-proj', evidence: 'keep this evidence' }),
      sources: [{ id: 's1', lineKey: 'tx-9:split-1', transactionId: 'tx-9', splitId: 'split-1', amount: money('-25.00') }],
      depreciationEntries: [{ id: 'e1', month: '2025-01', amount: money('10.00'), basis: 'RECOMMENDED', postedAt: day('2025-02-01') }],
    }
    const detailService = createFixedAssetService(fakeDb({ asset: detailed }).db)
    const got = await detailService.getFixedAsset('owner', 'asset-1')
    expect(got.workspaceId).toBeNull()
    expect(got.evidence).toBe('keep this evidence')
    expect(got.sources[0]).toMatchObject({ lineKey: 'tx-9:split-1', amountCents: -2500 })
    expect(JSON.stringify(got)).not.toContain('foreign-proj')

    const preview = await detailService.previewDepreciationSchedule('owner', 'asset-1')
    expect(preview.asset.workspaceId).toBeNull()
    expect(JSON.stringify(preview.asset)).not.toContain('foreign-proj')

    const { db, tx } = fakeDb({ asset: assetRow({ projectId: 'foreign-proj' }) })
    const updated = await createFixedAssetService(db).updateFixedAsset('owner', 'asset-1', { name: 'Renamed' })
    expect(updated.workspaceId).toBeNull()
    expect(JSON.stringify(updated)).not.toContain('foreign-proj')
    const updateData = (tx.fixedAsset.update.mock.calls[0][0] as unknown as { data: Record<string, unknown> }).data
    expect(updateData).not.toHaveProperty('projectId')
  })

  it('rejects promotion inheriting a foreign transaction or split project before creating anything', async () => {
    const txFake = fakeDb({ transactions: [outflowTx({ projectId: 'foreign-proj' })] })
    await expect(promote(createFixedAssetService(txFake.db), {})).rejects.toMatchObject({ status: 404 })
    expect(txFake.tx.fixedAsset.create).not.toHaveBeenCalled()

    const splitFake = fakeDb({
      transactions: [outflowTx({
        splits: [
          { id: 'split-1', amount: money('-3000.00'), projectId: 'foreign-proj' },
          { id: 'split-2', amount: money('-2000.00'), projectId: 'prop-1' },
        ],
      })],
    })
    await expect(promote(createFixedAssetService(splitFake.db), {}, [{ transactionId: 'tx-1', splitId: 'split-1' }]))
      .rejects.toMatchObject({ status: 404 })
    expect(splitFake.tx.fixedAsset.create).not.toHaveBeenCalled()
    expect(splitFake.tx.transactionSplit.updateMany).not.toHaveBeenCalled()
  })

  it('preserves explicit null, explicit owned, mixed-to-null and split-revision conflicts on promotion', async () => {
    const explicitNull = fakeDb({ transactions: [outflowTx({ projectId: 'foreign-proj' })] })
    const nullResult = await promote(createFixedAssetService(explicitNull.db), { workspaceId: null })
    expect(nullResult.asset.workspaceId).toBeNull()
    expect(JSON.stringify(nullResult.asset)).not.toContain('foreign-proj')
    expect(explicitNull.tx.fixedAsset.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ projectId: null }),
    }))

    const explicitOwned = fakeDb({ transactions: [outflowTx({ projectId: 'foreign-proj' })] })
    const ownedResult = await promote(createFixedAssetService(explicitOwned.db), { workspaceId: 'prop-1' })
    expect(ownedResult.asset.workspaceId).toBe('prop-1')

    const mixed = fakeDb({
      projects: ['prop-1', 'prop-2'],
      transactions: [
        outflowTx({ id: 'tx-1', projectId: 'prop-1', amount: money('-1000.00') }),
        outflowTx({ id: 'tx-2', projectId: 'prop-2', amount: money('-2000.00') }),
      ],
    })
    const mixedResult = await promote(createFixedAssetService(mixed.db), {}, [{ transactionId: 'tx-1' }, { transactionId: 'tx-2' }])
    expect(mixedResult.totalCostCents).toBe(300_000)
    expect(mixedResult.asset.workspaceId).toBeNull()

    const mixedNull = fakeDb({
      transactions: [
        outflowTx({ id: 'tx-1', projectId: 'prop-1', amount: money('-1000.00') }),
        outflowTx({ id: 'tx-2', projectId: null, amount: money('-2000.00') }),
      ],
    })
    const mixedNullResult = await promote(createFixedAssetService(mixedNull.db), {}, [{ transactionId: 'tx-1' }, { transactionId: 'tx-2' }])
    expect(mixedNullResult.asset.workspaceId).toBeNull()

    const stale = fakeDb({ transactions: [outflowTx()] })
    await expect(createFixedAssetService(stale.db).promoteLinesToFixedAsset('owner', {
      lines: [{ transactionId: 'tx-1' }],
      capitalPurchaseCategoryId: 'cat-capital',
      asset: { name: 'Roof', assetClass: 'RESIDENTIAL_RENTAL_BUILDING' },
      expectedSplitRevisions: { 'tx-1': 1 },
    })).rejects.toMatchObject({ status: 409, code: 'SPLIT_REVISION_CONFLICT' })
    expect(stale.tx.fixedAsset.create).not.toHaveBeenCalled()
  })
})
