import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  transactionFindMany: vi.fn(),
  categoryFindMany: vi.fn(),
  payeeFindMany: vi.fn(),
  projectFindMany: vi.fn(),
  ruleFindMany: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    transaction: { findMany: mocks.transactionFindMany },
    category: { findMany: mocks.categoryFindMany },
    payee: { findMany: mocks.payeeFindMany },
    project: { findMany: mocks.projectFindMany },
    categorizationRule: { findMany: mocks.ruleFindMany },
  },
}))
vi.mock('@/lib/agent/finance-tools', () => ({
  FINANCE_TOOLS: [],
  dispatchTool: vi.fn(async () => ''),
}))

import {
  RULES_TOOLS,
  emit_rule_suggestion,
  get_project_transactions,
  loadRulesContext,
  type RulesContext,
  type RulesSseEvent,
} from './rules-tools'

const ACME = 'Acme Ltd'

function makeCtx(): { ctx: RulesContext; events: RulesSseEvent[] } {
  const events: RulesSseEvent[] = []
  const projectMap = new Map([[ACME.toLowerCase(), 'proj-1']])
  const ctx: RulesContext = {
    send: (event) => events.push(event),
    transactions: [{
      id: 'tx-1',
      amount: -50,
      description: 'Acme Ltd invoice payment',
      payeeName: null,
      categoryId: null,
      accountName: 'Main',
      currency: 'EUR',
      projectId: 'proj-1',
      workspaceId: 'proj-1',
      tags: [],
    }],
    categoryMap: new Map([['software', 'cat-1']]),
    payeeMap: new Map(),
    projectMap,
    workspaceMap: projectMap,
    coveredByExisting: new Set(),
    coveredThisRun: new Set(),
  }
  return { ctx, events }
}

function emitArgs(extra: Record<string, unknown> = {}) {
  return {
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'Acme Ltd invoice' }] },
    categoryName: 'Software',
    payeeName: null,
    confidence: 'high' as const,
    reasoning: 'Repeated Acme Ltd invoice charges.',
    ...extra,
  }
}

describe('emit_rule_suggestion project-name aliases (LLM tool args)', () => {
  it('accepts the canonical projectName and emits dual SSE output', async () => {
    const { ctx, events } = makeCtx()
    const result = await emit_rule_suggestion('user-1', emitArgs({ projectName: ACME }), ctx)
    expect(result).toMatch(/^Emitted:/)
    expect(events).toHaveLength(1)
    expect(events[0].rule).toMatchObject({
      projectId: 'proj-1',
      workspaceId: 'proj-1',
      projectName: ACME,
      workspaceName: ACME,
    })
  })

  it('accepts the legacy workspaceName fallback when projectName is omitted', async () => {
    const { ctx, events } = makeCtx()
    const result = await emit_rule_suggestion('user-1', emitArgs({ workspaceName: ACME }), ctx)
    expect(result).toMatch(/^Emitted:/)
    expect(events[0].rule).toMatchObject({
      projectId: 'proj-1',
      workspaceId: 'proj-1',
      projectName: ACME,
      workspaceName: ACME,
    })
  })

  it('accepts both spellings when they name the same project', async () => {
    const { ctx, events } = makeCtx()
    const result = await emit_rule_suggestion('user-1', emitArgs({ projectName: ACME, workspaceName: ACME.toLowerCase() }), ctx)
    expect(result).toMatch(/^Emitted:/)
    expect(events[0].rule?.projectName).toBe(ACME)
  })

  it('rejects conflicting projectName/workspaceName values without emitting', async () => {
    const { ctx, events } = makeCtx()
    const result = await emit_rule_suggestion('user-1', emitArgs({ projectName: ACME, workspaceName: 'Other Co' }), ctx)
    expect(result).toMatch(/^Rejected: conflicting projectName/)
    expect(events).toHaveLength(0)
  })

  it('rejects an unknown canonical projectName with the available list', async () => {
    const { ctx, events } = makeCtx()
    const result = await emit_rule_suggestion('user-1', emitArgs({ projectName: 'Nope Co' }), ctx)
    expect(result).toMatch(/^Rejected: projectName\/workspaceName "Nope Co" not found/)
    expect(result).toContain(ACME.toLowerCase())
    expect(events).toHaveLength(0)
  })

  it('emits null dual fields when no project is assigned', async () => {
    const { ctx, events } = makeCtx()
    const result = await emit_rule_suggestion('user-1', emitArgs(), ctx)
    expect(result).toMatch(/^Emitted:/)
    expect(events[0].rule).toMatchObject({
      projectId: null,
      workspaceId: null,
      projectName: null,
      workspaceName: null,
    })
  })
})

describe('emit_rule_suggestion tool schema', () => {
  it('publishes canonical projectName and marks workspaceName as a deprecated alias', () => {
    const tool = RULES_TOOLS.find((t) => t.function.name === 'emit_rule_suggestion')
    expect(tool).toBeDefined()
    const properties = (tool!.function.parameters as { properties: Record<string, { description?: string }> }).properties
    expect(properties.projectName).toBeDefined()
    expect(properties.projectName.description).toMatch(/Canonical project name/)
    expect(properties.workspaceName).toBeDefined()
    expect(properties.workspaceName.description).toMatch(/Deprecated legacy alias for projectName/)
  })
})

describe('loadRulesContext dual project fields', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.transactionFindMany.mockResolvedValue([{
      id: 'tx-1',
      amount: '-50',
      description: 'Acme Ltd invoice payment',
      categoryId: null,
      projectId: 'proj-1',
      tags: [],
      payee: null,
      account: { name: 'Main', currency: 'EUR' },
    }])
    mocks.categoryFindMany.mockResolvedValue([{ id: 'cat-1', name: 'Software' }])
    mocks.payeeFindMany.mockResolvedValue([])
    mocks.projectFindMany.mockResolvedValue([{ id: 'proj-1', name: ACME }])
    mocks.ruleFindMany.mockResolvedValue([])
  })

  it('snapshots carry both projectId and workspaceId, and both maps resolve names', async () => {
    const loaded = await loadRulesContext('user-1')
    expect(loaded.transactions[0]).toMatchObject({ projectId: 'proj-1', workspaceId: 'proj-1' })
    expect(loaded.projectMap.get(ACME.toLowerCase())).toBe('proj-1')
    expect(loaded.workspaceMap.get(ACME.toLowerCase())).toBe('proj-1')
    expect(loaded.projectMap).toBe(loaded.workspaceMap)
  })

  it('treats a foreign stored projectId on a transaction as unassigned', async () => {
    mocks.transactionFindMany.mockResolvedValue([{
      id: 'tx-foreign',
      amount: '-50',
      description: 'Acme Ltd invoice payment',
      categoryId: null,
      projectId: 'proj-foreign',
      tags: [],
      payee: null,
      account: { name: 'Main', currency: 'EUR' },
    }])
    const loaded = await loadRulesContext('user-1')
    expect(loaded.transactions[0].projectId).toBeNull()
    expect(JSON.stringify(loaded.transactions)).not.toContain('proj-foreign')
  })
})

describe('get_project_transactions foreign assignment', () => {
  it('does not surface an assignment id that is not in the owned map', async () => {
    const { ctx } = makeCtx()
    const base = ctx.transactions[0]
    ctx.transactions = [
      { ...base, id: 'tx-foreign-1', projectId: 'proj-foreign' },
      { ...base, id: 'tx-foreign-2', projectId: 'proj-foreign' },
    ]
    const result = await get_project_transactions('user-1', {}, ctx)
    expect(result).not.toContain('proj-foreign')
    expect(result).toBe('No project-tagged groups with 2+ transactions found.')
  })
})
