/**
 * Synthetic regressions for live financial-statement serializer masking (B5).
 * A fake Prisma client holds rows whose project links point at a foreign
 * owner's records (corrupt or transferred links). Live list/get serializers
 * must drop those project links; account scope IDs pass through raw, and
 * nothing here touches the statement loader, preview computation or
 * snapshot payloads.
 */
import { describe, expect, it, vi } from 'vitest'
import { createFinancialStatementsService } from './service'

const FOREIGN_PROJECT_ID = 'foreign-project-secret'
const FOREIGN_ACCOUNT_ID = 'foreign-account-secret'

const day = (value: string) => new Date(`${value}T00:00:00Z`)

function setRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'set-1', userId: 'owner', entityName: 'Synthetic LLC', basis: 'CASH', fiscalYear: 2026,
    asOfDate: day('2026-01-31'), currency: 'USD',
    accountIds: ['acc-owned-1', FOREIGN_ACCOUNT_ID],
    personalProjectIds: ['prop-owned-1', FOREIGN_PROJECT_ID],
    comparatives: [], includeDepreciation: false, waivers: [], varianceNotes: [],
    status: 'DRAFT' as const,
    createdAt: day('2026-02-01'), updatedAt: day('2026-02-01'),
    snapshots: [],
    ...overrides,
  }
}

function debtRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'debt-1', userId: 'owner', creditor: 'Synthetic Bank', kind: 'MORTGAGE',
    projectId: FOREIGN_PROJECT_ID, currency: 'USD',
    originalAmount: null, originationDate: null, interestRatePct: null, monthlyPayment: null,
    maturityDate: null, collateral: null, status: 'CURRENT', toBeRefinanced: false,
    balances: [], createdAt: day('2026-01-01'), updatedAt: day('2026-01-01'),
    ...overrides,
  }
}

function itemRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'item-1', userId: 'owner', projectId: FOREIGN_PROJECT_ID,
    kind: 'OTHER_ASSET', label: 'Synthetic prepaid', date: day('2026-01-01'),
    amount: '25.00', currency: 'USD', evidence: null,
    createdAt: day('2026-01-01'), updatedAt: day('2026-01-01'),
    ...overrides,
  }
}

function fakeDb(rows: {
  sets?: ReturnType<typeof setRow>[]
  debts?: ReturnType<typeof debtRow>[]
  items?: ReturnType<typeof itemRow>[]
}) {
  const ownedProjects = new Set(['prop-owned-1'])
  return {
    project: {
      findMany: vi.fn(async ({ where }: { where: { userId: string; id: { in: string[] } } }) =>
        where.id.in.filter(id => ownedProjects.has(id)).map(id => ({ id }))),
    },
    financialStatementSet: {
      findMany: vi.fn(async () => rows.sets ?? []),
      findFirst: vi.fn(async () => (rows.sets ?? [])[0] ?? null),
    },
    debt: { findMany: vi.fn(async () => rows.debts ?? []) },
    balanceItem: { findMany: vi.fn(async () => rows.items ?? []) },
  }
}

describe('live set summaries (B5)', () => {
  it('listSets drops foreign personal-project IDs, keeps owned ones, and passes accountIds through raw', async () => {
    const service = createFinancialStatementsService(fakeDb({ sets: [setRow()] }) as never)
    const sets = await service.listSets('owner')
    expect(sets).toHaveLength(1)
    expect(sets[0].accountIds).toEqual(['acc-owned-1', FOREIGN_ACCOUNT_ID])
    expect(sets[0].personalWorkspaceIds).toEqual(['prop-owned-1'])
    expect(JSON.stringify(sets[0].personalWorkspaceIds)).not.toContain(FOREIGN_PROJECT_ID)
  })

  it('getSet applies the same live personal-project filtering', async () => {
    const service = createFinancialStatementsService(fakeDb({ sets: [setRow()] }) as never)
    const set = await service.getSet('owner', 'set-1')
    expect(set.accountIds).toEqual(['acc-owned-1', FOREIGN_ACCOUNT_ID])
    expect(set.personalWorkspaceIds).toEqual(['prop-owned-1'])
  })
})

describe('live debt and balance-item serializers (B5)', () => {
  it('listDebts nulls foreign project links and preserves owned ones', async () => {
    const service = createFinancialStatementsService(fakeDb({
      debts: [
        debtRow({ id: 'debt-foreign', projectId: FOREIGN_PROJECT_ID }),
        debtRow({ id: 'debt-owned', projectId: 'prop-owned-1' }),
        debtRow({ id: 'debt-none', projectId: null }),
      ],
    }) as never)
    const debts = await service.listDebts('owner')
    expect(debts.find(debt => debt.id === 'debt-foreign')?.workspaceId).toBeNull()
    expect(debts.find(debt => debt.id === 'debt-owned')?.workspaceId).toBe('prop-owned-1')
    expect(debts.find(debt => debt.id === 'debt-none')?.workspaceId).toBeNull()
    expect(JSON.stringify(debts)).not.toContain(FOREIGN_PROJECT_ID)
  })

  it('listItems nulls foreign project links and preserves owned ones', async () => {
    const service = createFinancialStatementsService(fakeDb({
      items: [
        itemRow({ id: 'item-foreign', projectId: FOREIGN_PROJECT_ID }),
        itemRow({ id: 'item-owned', projectId: 'prop-owned-1' }),
      ],
    }) as never)
    const items = await service.listItems('owner')
    expect(items.find(item => item.id === 'item-foreign')).toMatchObject({ workspaceId: null, amountCents: 2500 })
    expect(items.find(item => item.id === 'item-owned')?.workspaceId).toBe('prop-owned-1')
    expect(JSON.stringify(items)).not.toContain(FOREIGN_PROJECT_ID)
  })

  it('updateDebt masks a retained foreign link when the project is not changed', async () => {
    const stored = debtRow({ id: 'debt-1', projectId: FOREIGN_PROJECT_ID })
    const localDb = fakeDb({ debts: [stored] })
    localDb.debt = {
      findFirst: vi.fn(async () => stored),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...stored, ...data })),
    } as never
    const service = createFinancialStatementsService(localDb as never)
    const updated = await service.updateDebt('owner', 'debt-1', { creditor: 'Renamed Bank' })
    expect(updated.workspaceId).toBeNull()
    expect(updated.creditor).toBe('Renamed Bank')
    expect(JSON.stringify(updated)).not.toContain(FOREIGN_PROJECT_ID)
  })

  it('updateItem masks a retained foreign link when the project is not changed', async () => {
    const stored = itemRow({ id: 'item-1', projectId: FOREIGN_PROJECT_ID })
    const localDb = fakeDb({ items: [stored] })
    localDb.balanceItem = {
      findFirst: vi.fn(async () => stored),
      update: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ ...stored, ...data })),
    } as never
    const service = createFinancialStatementsService(localDb as never)
    const updated = await service.updateItem('owner', 'item-1', { label: 'Renamed item' })
    expect(updated.workspaceId).toBeNull()
    expect(updated.label).toBe('Renamed item')
  })
})
