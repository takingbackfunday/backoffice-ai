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
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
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
    },
    project: {
      findMany: vi.fn(async ({ where }: { where: { userId: string; id: { in: string[] } } }) =>
        where.id.in
          .filter(id => state.projects.get(id) === where.userId)
          .map(id => ({ id }))),
    },
  },
}))

import { getPaymentRule, serializePaymentRule } from './service'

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
