/**
 * Synthetic regressions for live payment-rule project-link masking (B5).
 * The Prisma singleton is mocked with in-memory rows; no database is used.
 * A stored rule pointing at a missing/foreign project must serialize as
 * unassigned on live reads, while owned links and the stored row survive.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const FOREIGN_PROJECT_ID = 'foreign-project-secret'
const OWNED_PROJECT_ID = 'owned-project-1'

type FakeRule = {
  id: string; debtId: string; userId: string
  matchAccountId: string | null; matchPayeeId: string | null; matchDescription: string | null
  scheduledPayment: { toFixed: (digits: number) => string }
  principalCategoryId: string; interestCategoryId: string
  escrowMode: string; scheduledEscrow: { toFixed: (digits: number) => string } | null
  escrowCategoryId: string | null; projectId: string | null; isActive: boolean
  createdAt: Date; updatedAt: Date
}

const state = vi.hoisted(() => ({
  debts: new Map<string, { id: string; userId: string; creditor: string; collateral: string | null }>(),
  rules: new Map<string, FakeRule>(),
  projects: new Map<string, string>(), // projectId -> userId
  ruleUpserts: 0,
}))

const accountsMock = vi.hoisted(() => ({ lockOwnedAccounts: vi.fn() }))
vi.mock('@/lib/accounts', () => ({ lockOwnedAccounts: accountsMock.lockOwnedAccounts }))

vi.mock('@/lib/prisma', () => {
  const money = (value: string) => ({ toFixed: () => value })
  const fake: Record<string, unknown> = {
    debt: {
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) => {
        const debt = state.debts.get(where.id)
        return debt && debt.userId === where.userId ? debt : null
      }),
    },
    debtPaymentRule: {
      findFirst: vi.fn(async ({ where }: { where: { debtId: string; userId: string } }) => {
        const rule = state.rules.get(where.debtId)
        return rule && rule.userId === where.userId ? rule : null
      }),
      upsert: vi.fn(async ({ create }: { create: Record<string, never> & {
        userId: string; matchAccountId: string | null; matchPayeeId: string | null
        matchDescription: string | null; scheduledPayment: string; principalCategoryId: string
        interestCategoryId: string; escrowMode: string; scheduledEscrow: string | null
        escrowCategoryId: string | null; isActive: boolean
      } }) => {
        state.ruleUpserts++
        return {
          id: 'rule-1', debtId: 'debt-1', userId: create.userId,
          matchAccountId: create.matchAccountId, matchPayeeId: create.matchPayeeId,
          matchDescription: create.matchDescription,
          scheduledPayment: money(create.scheduledPayment),
          principalCategoryId: create.principalCategoryId,
          interestCategoryId: create.interestCategoryId,
          escrowMode: create.escrowMode,
          scheduledEscrow: create.scheduledEscrow === null ? null : money(create.scheduledEscrow),
          escrowCategoryId: create.escrowCategoryId, projectId: null, isActive: create.isActive,
          createdAt: new Date('2026-01-01T00:00:00Z'), updatedAt: new Date('2026-01-02T00:00:00Z'),
        }
      }),
    },
    category: {
      findFirst: vi.fn(async ({ where }: { where: { id: string } }) => ({ id: where.id })),
    },
    project: {
      findMany: vi.fn(async ({ where }: { where: { userId: string; id: { in: string[] } } }) =>
        where.id.in
          .filter(id => state.projects.get(id) === where.userId)
          .map(id => ({ id }))),
      findFirst: vi.fn(async () => ({ id: OWNED_PROJECT_ID })),
    },
  }
  fake.$transaction = vi.fn(async (cb: (client: typeof fake) => unknown) => cb(fake))
  return { prisma: fake }
})

import { missing } from '@/lib/domain/errors'
import { getPaymentRule, serializePaymentRule, upsertPaymentRule } from './service'

function ruleRow(overrides: Partial<FakeRule> = {}): FakeRule {
  return {
    id: 'rule-1', debtId: 'debt-1', userId: 'owner',
    matchAccountId: 'acc-1', matchPayeeId: null, matchDescription: null,
    scheduledPayment: { toFixed: () => '1000.00' },
    principalCategoryId: 'cat-principal', interestCategoryId: 'cat-interest',
    escrowMode: 'NONE', scheduledEscrow: null, escrowCategoryId: null,
    projectId: OWNED_PROJECT_ID, isActive: true,
    createdAt: new Date('2026-01-01T00:00:00Z'), updatedAt: new Date('2026-01-02T00:00:00Z'),
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  accountsMock.lockOwnedAccounts.mockResolvedValue(undefined)
  state.ruleUpserts = 0
  state.debts.clear()
  state.rules.clear()
  state.projects.clear()
  state.projects.set(OWNED_PROJECT_ID, 'owner')
  state.projects.set(FOREIGN_PROJECT_ID, 'other-user')
  state.debts.set('debt-1', { id: 'debt-1', userId: 'owner', creditor: 'Synthetic Bank', collateral: null })
})

describe('serializePaymentRule (pure)', () => {
  it('masks unowned and missing links when an owned-project set is supplied', () => {
    const ownedProjectIds = new Set([OWNED_PROJECT_ID])
    expect(serializePaymentRule(ruleRow({ projectId: FOREIGN_PROJECT_ID }) as never, ownedProjectIds).workspaceId).toBeNull()
    expect(serializePaymentRule(ruleRow({ projectId: 'missing-project' }) as never, ownedProjectIds).workspaceId).toBeNull()
    expect(serializePaymentRule(ruleRow({ projectId: OWNED_PROJECT_ID }) as never, ownedProjectIds).workspaceId)
      .toBe(OWNED_PROJECT_ID)
    expect(serializePaymentRule(ruleRow({ projectId: null }) as never, ownedProjectIds).workspaceId).toBeNull()
  })
})

describe('getPaymentRule (live read)', () => {
  it('nulls a foreign project link without rewriting the stored rule', async () => {
    state.rules.set('debt-1', ruleRow({ projectId: FOREIGN_PROJECT_ID }))
    const rule = await getPaymentRule('owner', 'debt-1')
    expect(rule?.workspaceId).toBeNull()
    expect(JSON.stringify(rule)).not.toContain(FOREIGN_PROJECT_ID)
    expect(state.rules.get('debt-1')?.projectId).toBe(FOREIGN_PROJECT_ID)
  })

  it('preserves an owned project link', async () => {
    state.rules.set('debt-1', ruleRow({ projectId: OWNED_PROJECT_ID }))
    const rule = await getPaymentRule('owner', 'debt-1')
    expect(rule?.workspaceId).toBe(OWNED_PROJECT_ID)
    expect(rule).toMatchObject({ debtId: 'debt-1', scheduledPayment: '1000.00', isActive: true })
  })

  it('still hides rules on foreign debts', async () => {
    state.rules.set('debt-1', ruleRow({ projectId: OWNED_PROJECT_ID }))
    await expect(getPaymentRule('other-user', 'debt-1')).rejects.toMatchObject({ status: 404 })
  })
})

describe('upsertPaymentRule matchAccountId lock', () => {
  const ruleInput = {
    matchAccountId: 'acc-1', scheduledPaymentCents: 100_000,
    principalCategoryId: 'cat-principal', interestCategoryId: 'cat-interest',
  }

  it('locks the match account inside the upsert transaction', async () => {
    const rule = await upsertPaymentRule('owner', 'debt-1', ruleInput)
    expect(accountsMock.lockOwnedAccounts).toHaveBeenCalledWith(expect.anything(), 'owner', ['acc-1'])
    expect(state.ruleUpserts).toBe(1)
    expect(rule).toMatchObject({ debtId: 'debt-1', matchAccountId: 'acc-1', scheduledPayment: '1000.00' })
  })

  it('refuses with 404 and upserts nothing when the match account is missing or foreign', async () => {
    accountsMock.lockOwnedAccounts.mockRejectedValue(missing())
    await expect(upsertPaymentRule('owner', 'debt-1', ruleInput))
      .rejects.toMatchObject({ status: 404, message: 'Record not found.' })
    expect(state.ruleUpserts).toBe(0)
  })
})
