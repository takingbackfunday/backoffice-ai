import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CategorizationRule } from '@/generated/prisma/client'
import type { SavedRuleChange } from './saved-rule-domain'

const mocks = vi.hoisted(() => ({
  prisma: {
    $transaction: vi.fn(),
    categorizationRule: { findMany: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    project: { findMany: vi.fn() },
    userPreference: { findUnique: vi.fn() },
    savedRuleChangeReceipt: { findUnique: vi.fn(), create: vi.fn() },
  },
  prepareChange: vi.fn(),
  simulateChange: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('./saved-rule-domain', () => ({
  prepareChange: mocks.prepareChange,
  ruleRevision: (row: CategorizationRule) => createHash('sha256')
    .update(JSON.stringify([
      row.id, row.updatedAt.toISOString(), row.name, row.priority, row.conditions,
      row.categoryId, row.categoryName, row.payeeId, row.projectId, row.setNotes, row.addTags, row.isActive,
    ]))
    .digest('hex'),
}))
vi.mock('./saved-rule-simulation', () => ({ simulateChange: mocks.simulateChange }))

import { ruleRevision } from './saved-rule-domain'
import { applyRuleChange, previewRuleChange } from './saved-rule-service'

const USER = 'user-1'
const T0 = Date.parse('2026-12-18T10:00:00.000Z')
const PLACEHOLDER = new Date(0)
let now = T0
let nowSpy: ReturnType<typeof vi.spyOn>
let rows: CategorizationRule[]
let receipt: Record<string, unknown> | null
let businessType: string | null
let failTransactions = 0
let transactionOptions: unknown[] = []

function rule(overrides: Partial<CategorizationRule> = {}): CategorizationRule {
  return {
    id: 'rule-1',
    userId: USER,
    name: 'General ACME',
    priority: 50,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'ACME' }] },
    categoryName: 'Software',
    categoryId: 'cat-software',
    payeeId: null,
    projectId: null,
    setNotes: null,
    addTags: [],
    isActive: true,
    createdAt: new Date(T0 - 86_400_000),
    updatedAt: new Date(T0 - 3_600_000),
    ...overrides,
  }
}

const definition = {
  name: 'Hosting ahead',
  priority: 40,
  isActive: true,
  conditions: { op: 'and' as const, defs: [{ field: 'description' as const, operator: 'contains' as const, value: 'ACME' }] },
  categoryId: 'cat-software',
  payeeId: null,
  projectId: null,
  setNotes: null,
  addTags: ['acme'],
}

const scope = {
  dateFrom: '2026-11-01',
  dateTo: '2026-11-30',
  accountIds: ['acct-1'],
}

function sorted(values: CategorizationRule[]) {
  return [...values].sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id))
}

/** Faithful stand-in for the peer domain contract: revision is NOT checked here. */
function fakePrepareChange(_db: unknown, userId: string, change: SavedRuleChange, all: CategorizationRule[]) {
  if (change.op === 'create') {
    const after: CategorizationRule = {
      id: 'derived-create-id',
      userId,
      name: change.definition.name,
      priority: change.definition.priority,
      conditions: { all: change.definition.conditions.defs },
      categoryName: 'Software',
      categoryId: change.definition.categoryId,
      payeeId: change.definition.payeeId,
      projectId: change.definition.projectId,
      setNotes: change.definition.setNotes,
      addTags: [...change.definition.addTags],
      isActive: change.definition.isActive,
      createdAt: PLACEHOLDER,
      updatedAt: PLACEHOLDER,
    }
    return { before: null, after, targets: { categoryId: after.categoryId, categoryName: after.categoryName } }
  }
  const before = all.find(row => row.id === change.ruleId) ?? null
  if (change.op === 'delete') return { before, after: null, targets: {} }
  const patch = change.patch ?? {}
  const after: CategorizationRule = {
    ...before!,
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
    ...(patch.categoryId !== undefined ? { categoryId: patch.categoryId, categoryName: 'Software' } : {}),
  }
  return {
    before, after,
    targets: {
      categoryId: after.categoryId,
      project: after.projectId ? { id: after.projectId, name: null } : null,
    },
  }
}

beforeEach(() => {
  now = T0
  nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now)
  vi.stubEnv('ENCRYPTION_SECRET', 'test-secret')
  rows = [rule()]
  receipt = null
  businessType = 'freelance'
  failTransactions = 0
  transactionOptions = []

  const tx = {
    categorizationRule: mocks.prisma.categorizationRule,
    project: mocks.prisma.project,
    userPreference: mocks.prisma.userPreference,
    savedRuleChangeReceipt: mocks.prisma.savedRuleChangeReceipt,
  } as never
  mocks.prisma.$transaction.mockImplementation(async (callback: (txArg: unknown) => unknown, options?: unknown) => {
    transactionOptions.push(options)
    if (failTransactions > 0) {
      failTransactions--
      throw Object.assign(new Error('serialization failure'), { code: 'P2034' })
    }
    return callback(tx)
  })

  mocks.prisma.categorizationRule.findMany.mockImplementation(async () => sorted(rows))
  mocks.prisma.categorizationRule.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    const created = {
      ...data,
      createdAt: new Date(now),
      updatedAt: new Date(now),
    } as unknown as CategorizationRule
    rows = [...rows, created]
    return structuredClone(created)
  })
  mocks.prisma.categorizationRule.update.mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
    const updated = {
      ...rows.find(row => row.id === where.id)!,
      ...data,
      updatedAt: new Date(now + 60_000),
    }
    rows = rows.map(row => (row.id === where.id ? updated : row))
    return structuredClone(updated)
  })
  mocks.prisma.categorizationRule.delete.mockImplementation(async ({ where }: { where: { id: string } }) => {
    const removed = rows.find(row => row.id === where.id)!
    rows = rows.filter(row => row.id !== where.id)
    return structuredClone(removed)
  })
  mocks.prisma.project.findMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
    where.id.in.filter(id => id === 'proj-1').map(id => ({ id })))
  mocks.prisma.userPreference.findUnique.mockImplementation(async () => ({ businessType }))
  mocks.prisma.savedRuleChangeReceipt.findUnique.mockImplementation(
    async ({ where }: { where: { userId_requestId: { userId: string; requestId: string } } }) => (
      receipt && receipt.userId === where.userId_requestId.userId && receipt.requestId === where.userId_requestId.requestId
        ? structuredClone(receipt)
        : null
    ),
  )
  mocks.prisma.savedRuleChangeReceipt.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
    receipt = { id: 'receipt-1', createdAt: new Date(now), ...data }
    return structuredClone(receipt)
  })

  mocks.prepareChange.mockImplementation(fakePrepareChange)
  mocks.simulateChange.mockImplementation(async () => ({ summary: { matched: 3, wins: 2 }, digest: 'simulation-digest-1' }))
})

afterEach(() => {
  nowSpy.mockRestore()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

const requestId = '12345678-1234-4234-8234-1234567890ab'

describe('previewRuleChange', () => {
  it('previews a create with conflicts, no simulation without scope, and writes nothing', async () => {
    const preview = await previewRuleChange(USER, { change: { op: 'create', draftId: requestId, definition } })

    expect(preview.operation).toBe('create')
    expect(preview.ruleId).toBe('derived-create-id')
    expect(preview.before).toBeNull()
    expect(preview.after).toMatchObject({ id: 'derived-create-id', name: 'Hosting ahead', priority: 40, projectId: null })
    expect(preview.after).not.toHaveProperty('revision')
    expect(preview.after).not.toHaveProperty('createdAt')
    expect(preview.beforeRevision).toBeNull()
    expect(preview.simulation).toBeNull()
    expect(preview.scope).toBeNull()
    expect(preview.previewHash).toMatch(/^[0-9a-f]{64}$/)
    expect(preview.expiresAt).toBe(new Date(T0 + 15 * 60_000).toISOString())
    expect(preview.historicalRowsChanged).toBe(0)
    // Identical conditions, different outputs: the detector flags the pair.
    expect(preview.conflicts.length).toBeGreaterThan(0)
    expect(preview.conflicts.every(conflict => conflict.ruleId === 'derived-create-id' || conflict.otherRuleId === 'derived-create-id')).toBe(true)

    expect(mocks.prisma.categorizationRule.findMany).toHaveBeenCalledWith({
      where: { userId: USER },
      orderBy: [{ priority: 'asc' }, { id: 'asc' }],
    })
    expect(mocks.prepareChange).toHaveBeenCalledWith(expect.anything(), USER, expect.objectContaining({ op: 'create' }), rows)
    expect(mocks.simulateChange).not.toHaveBeenCalled()
    expect(mocks.prisma.categorizationRule.create).not.toHaveBeenCalled()
    expect(mocks.prisma.categorizationRule.update).not.toHaveBeenCalled()
    expect(mocks.prisma.categorizationRule.delete).not.toHaveBeenCalled()
    expect(mocks.prisma.savedRuleChangeReceipt.create).not.toHaveBeenCalled()
  })

  it('binds the scoped simulation summary and digest into the preview', async () => {
    const change = { op: 'create' as const, draftId: requestId, definition }
    const scoped = await previewRuleChange(USER, { change, scope })
    const unscoped = await previewRuleChange(USER, { change })

    expect(scoped.simulation).toEqual({ matched: 3, wins: 2 })
    expect(mocks.simulateChange).toHaveBeenCalledWith(
      expect.anything(), USER, scope, rows, null, expect.objectContaining({ id: 'derived-create-id' }), expect.any(Set),
    )
    expect(scoped.previewHash).not.toBe(unscoped.previewHash)
  })

  it('is deterministic for unchanged state and invalidated by a revision or business-type drift', async () => {
    const change = { op: 'create' as const, draftId: requestId, definition }
    const first = await previewRuleChange(USER, { change })
    const second = await previewRuleChange(USER, { change })
    expect(second.previewHash).toBe(first.previewHash)

    rows = [rule({ updatedAt: new Date(T0) })]
    expect((await previewRuleChange(USER, { change })).previewHash).not.toBe(first.previewHash)

    rows = [rule()]
    businessType = 'property'
    expect((await previewRuleChange(USER, { change })).previewHash).not.toBe(first.previewHash)
  })

  it('nulls a foreign projectId in pause preview DTOs while keeping revisions', async () => {
    rows = [rule({ projectId: 'proj-foreign' })]
    const change = {
      op: 'update' as const,
      ruleId: 'rule-1',
      expectedRevision: ruleRevision(rows[0]),
      patch: { isActive: false },
    }
    const preview = await previewRuleChange(USER, { change })
    expect(preview.before).toMatchObject({ projectId: null, revision: ruleRevision(rows[0]) })
    expect(preview.after).toMatchObject({ projectId: null, isActive: false })
    // Public targets are projected; the raw prepared targets remain the
    // hash input inside the service (apply below re-derives the same hash).
    expect(preview.targets).toMatchObject({ project: null })
    expect(JSON.stringify(preview)).not.toContain('proj-foreign')
    expect(rows[0].projectId).toBe('proj-foreign')
  })

  it('preserves an owned projectId in preview DTOs', async () => {
    rows = [rule({ projectId: 'proj-1' })]
    const change = {
      op: 'update' as const,
      ruleId: 'rule-1',
      expectedRevision: ruleRevision(rows[0]),
      patch: { isActive: false },
    }
    const preview = await previewRuleChange(USER, { change })
    expect(preview.before).toMatchObject({ projectId: 'proj-1' })
    expect(preview.after).toMatchObject({ projectId: 'proj-1' })
    expect(preview.targets).toMatchObject({ project: { id: 'proj-1' } })
  })

  it('rejects an update whose expectedRevision is already stale', async () => {
    await expect(previewRuleChange(USER, {
      change: { op: 'update', ruleId: 'rule-1', expectedRevision: 'bogus', patch: { priority: 10 } },
    })).rejects.toThrow(/stale_preview/)
  })

  it('requires ENCRYPTION_SECRET before touching the database', async () => {
    vi.stubEnv('ENCRYPTION_SECRET', '')
    await expect(previewRuleChange(USER, {
      change: { op: 'create', draftId: requestId, definition },
    })).rejects.toThrow('ENCRYPTION_SECRET is required')
    expect(mocks.prisma.categorizationRule.findMany).not.toHaveBeenCalled()
  })
})

describe('applyRuleChange', () => {
  async function previewUpdate() {
    const existing = rows[0]
    const change = {
      op: 'update' as const,
      ruleId: existing.id,
      expectedRevision: ruleRevision(existing),
      patch: { priority: 10 },
    }
    const preview = await previewRuleChange(USER, { change, scope })
    return { change, preview }
  }

  it('applies a verified update, writes the receipt atomically, and reports zero historical changes', async () => {
    const { change, preview } = await previewUpdate()
    const beforeRevision = ruleRevision(rows[0])

    const result = await applyRuleChange(USER, {
      change, scope, previewHash: preview.previewHash, expiresAt: preview.expiresAt, requestId,
    })

    expect(transactionOptions).toContainEqual({ isolationLevel: 'Serializable' })
    expect(mocks.prisma.categorizationRule.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'rule-1', userId: USER },
      data: expect.objectContaining({ priority: 10 }),
    }))
    const updateData = mocks.prisma.categorizationRule.update.mock.calls.at(-1)![0].data
    expect(updateData).not.toHaveProperty('id')
    expect(updateData).not.toHaveProperty('createdAt')
    expect(updateData).not.toHaveProperty('updatedAt')

    expect(mocks.prisma.savedRuleChangeReceipt.create).toHaveBeenCalledWith({
      data: {
        userId: USER,
        requestId,
        requestDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
        operation: 'update',
        ruleId: 'rule-1',
        beforeRevision,
        afterRevision: expect.stringMatching(/^[0-9a-f]{64}$/),
        approvalChannel: 'mcp_direct',
      },
    })
    expect(result).toMatchObject({
      id: 'receipt-1',
      requestId,
      operation: 'update',
      ruleId: 'rule-1',
      beforeRevision,
      deleted: false,
      approvalChannel: 'mcp_direct',
      historicalRowsChanged: 0,
      replayed: false,
    })
    expect(result.afterRevision).not.toBe(result.beforeRevision)
    expect(result.rule).toMatchObject({ id: 'rule-1', priority: 10 })
  })

  it('applies a pause by revision, masks the foreign assignment in the result and preserves storage', async () => {
    rows = [rule({ projectId: 'proj-foreign' })]
    const change = {
      op: 'update' as const,
      ruleId: 'rule-1',
      expectedRevision: ruleRevision(rows[0]),
      patch: { isActive: false },
    }
    const preview = await previewRuleChange(USER, { change })
    const result = await applyRuleChange(USER, {
      change, previewHash: preview.previewHash, expiresAt: preview.expiresAt, requestId,
    })
    expect(result.replayed).toBe(false)
    expect(result.rule).toMatchObject({ id: 'rule-1', projectId: null, isActive: false })
    expect(JSON.stringify(result)).not.toContain('proj-foreign')
    expect(rows[0].projectId).toBe('proj-foreign')
    expect(result.afterRevision).toBe(ruleRevision(rows[0]))
  })

  it('inserts a created rule under its deterministic ID without placeholder timestamps', async () => {
    const change = { op: 'create' as const, draftId: requestId, definition }
    const preview = await previewRuleChange(USER, { change })

    const result = await applyRuleChange(USER, {
      change, scope: undefined, previewHash: preview.previewHash, expiresAt: preview.expiresAt, requestId,
    })

    const createData = mocks.prisma.categorizationRule.create.mock.calls.at(-1)![0].data
    expect(createData).toMatchObject({ id: 'derived-create-id', userId: USER, name: 'Hosting ahead', priority: 40 })
    expect(createData).not.toHaveProperty('createdAt')
    expect(createData).not.toHaveProperty('updatedAt')
    expect(result).toMatchObject({ operation: 'create', ruleId: 'derived-create-id', beforeRevision: null, deleted: false, replayed: false })
    expect(result.afterRevision).toMatch(/^[0-9a-f]{64}$/)
    expect(rows.map(row => row.id)).toContain('derived-create-id')
  })

  it('deletes a rule and records a null after-revision', async () => {
    const existing = rows[0]
    const change = { op: 'delete' as const, ruleId: existing.id, expectedRevision: ruleRevision(existing) }
    const preview = await previewRuleChange(USER, { change })

    const result = await applyRuleChange(USER, {
      change, previewHash: preview.previewHash, expiresAt: preview.expiresAt, requestId,
    })

    expect(mocks.prisma.categorizationRule.delete).toHaveBeenCalledWith({ where: { id: 'rule-1', userId: USER } })
    expect(result).toMatchObject({
      operation: 'delete', ruleId: 'rule-1', deleted: true, afterRevision: null, resultingRevision: null, rule: null,
    })
    expect(rows).toHaveLength(0)
  })

  it('replays the same requestId and payload after expiry without rewriting', async () => {
    const { change, preview } = await previewUpdate()
    const input = { change, scope, previewHash: preview.previewHash, expiresAt: preview.expiresAt, requestId }

    const first = await applyRuleChange(USER, input)
    now = T0 + 60 * 60_000
    const second = await applyRuleChange(USER, input)

    expect(first.replayed).toBe(false)
    expect(second).toMatchObject({ id: first.id, replayed: true, requestId, ruleId: 'rule-1' })
    expect(mocks.prisma.categorizationRule.update).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.savedRuleChangeReceipt.create).toHaveBeenCalledTimes(1)
  })

  it('rejects a reused requestId carrying a different payload as request_conflict', async () => {
    const { change, preview } = await previewUpdate()
    await applyRuleChange(USER, { change, scope, previewHash: preview.previewHash, expiresAt: preview.expiresAt, requestId })

    await expect(applyRuleChange(USER, {
      change: { ...change, patch: { priority: 20 } },
      scope,
      previewHash: preview.previewHash,
      expiresAt: preview.expiresAt,
      requestId,
    })).rejects.toThrow(/request_conflict/)
    expect(mocks.prisma.categorizationRule.update).toHaveBeenCalledTimes(1)
  })

  it('rejects an expired preview before writing', async () => {
    const { change, preview } = await previewUpdate()
    now = Date.parse(preview.expiresAt)

    await expect(applyRuleChange(USER, {
      change, scope, previewHash: preview.previewHash, expiresAt: preview.expiresAt, requestId,
    })).rejects.toThrow(/preview_expired/)
    expect(mocks.prisma.categorizationRule.update).not.toHaveBeenCalled()
    expect(mocks.prisma.savedRuleChangeReceipt.create).not.toHaveBeenCalled()
  })

  it('rejects a tampered previewHash as stale_preview', async () => {
    const { change, preview } = await previewUpdate()

    await expect(applyRuleChange(USER, {
      change, scope, previewHash: '0'.repeat(64), expiresAt: preview.expiresAt, requestId,
    })).rejects.toThrow(/stale_preview/)
    expect(mocks.prisma.categorizationRule.update).not.toHaveBeenCalled()
  })

  it('rejects apply when a rule drifted after the preview as stale_preview', async () => {
    const { change, preview } = await previewUpdate()
    rows = [rule({ updatedAt: new Date(T0 - 1_000) })]

    await expect(applyRuleChange(USER, {
      change, scope, previewHash: preview.previewHash, expiresAt: preview.expiresAt, requestId,
    })).rejects.toThrow(/stale_preview/)
    expect(mocks.prisma.categorizationRule.update).not.toHaveBeenCalled()
    expect(mocks.prisma.savedRuleChangeReceipt.create).not.toHaveBeenCalled()
  })

  it('retries a Serializable serialization failure with fresh reads', async () => {
    const { change, preview } = await previewUpdate()
    transactionOptions = []
    failTransactions = 1

    const result = await applyRuleChange(USER, {
      change, scope, previewHash: preview.previewHash, expiresAt: preview.expiresAt, requestId,
    })

    expect(result.replayed).toBe(false)
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(3) // preview RepeatableRead + 2 apply attempts
    expect(mocks.prisma.categorizationRule.update).toHaveBeenCalledTimes(1)
  })
})
