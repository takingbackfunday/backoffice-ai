import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CategorizationRule, Prisma } from '@/generated/prisma/client'
import { FinanceInputError } from './finance-data'
import {
  applyInput, assertEvaluable, listInput, listRules, prepareChange, previewInput,
  ruleRevision, runInput, type SavedRuleChange,
} from './saved-rule-domain'

const mocks = vi.hoisted(() => ({ ruleFindMany: vi.fn(), ruleFindFirst: vi.fn(), projectFindMany: vi.fn() }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    categorizationRule: { findMany: mocks.ruleFindMany, findFirst: mocks.ruleFindFirst },
    project: { findMany: mocks.projectFindMany },
  },
}))

const userId = 'user-1'
const epoch = new Date('2026-01-01T00:00:00.000Z')
const DRAFT = '12345678-abcd-4333-8444-1234567890ab'
const REQUEST = '22345678-abcd-4333-8444-1234567890ab'

function row(overrides: Partial<CategorizationRule> = {}): CategorizationRule {
  return {
    id: 'rule-1', userId, name: 'ACME hosting', priority: 50, isActive: true,
    conditions: { all: [{ field: 'description', operator: 'contains', value: 'ACME' }] },
    categoryId: 'cat-1', categoryName: 'Software', payeeId: null, projectId: null,
    setNotes: null, addTags: [], createdAt: epoch, updatedAt: epoch,
    ...overrides,
  }
}

const change = (value: unknown): SavedRuleChange => previewInput.parse({ change: value }).change

function fakeDb(overrides: {
  businessType?: string | null
  category?: { id: string; name: string } | null
  payee?: { id: string; name: string } | null
  project?: Record<string, unknown> | null
} = {}) {
  const db = {
    userPreference: { findUnique: vi.fn(async () => ({ businessType: overrides.businessType === undefined ? 'freelance' : overrides.businessType })) },
    category: { findFirst: vi.fn(async () => (overrides.category === undefined ? { id: 'cat-1', name: 'Software' } : overrides.category)) },
    payee: { findFirst: vi.fn(async () => (overrides.payee === undefined ? { id: 'pay-1', name: 'ACME Inc' } : overrides.payee)) },
    project: {
      findFirst: vi.fn(async () => (overrides.project === undefined
        ? { id: 'proj-1', name: 'Client work', type: 'CLIENT', accountingRole: 'STANDARD', isActive: true }
        : overrides.project)),
    },
  }
  return { db: db as unknown as Prisma.TransactionClient, raw: db }
}

const createChange = (definition: Record<string, unknown> = {}) => change({
  op: 'create', draftId: DRAFT,
  definition: {
    name: 'ACME hosting',
    conditions: { op: 'and', defs: [{ field: 'description', operator: 'contains', value: 'ACME' }] },
    categoryId: 'cat-1',
    ...definition,
  },
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('ENCRYPTION_SECRET', 'test-secret')
})

describe('input schemas', () => {
  it('list defaults to page 1 / limit 25, caps limit at 100 and rejects caller owner IDs', () => {
    expect(listInput.parse({})).toEqual({ page: 1, limit: 25 })
    expect(listInput.parse({ active: false, page: 2, limit: 100 })).toEqual({ active: false, page: 2, limit: 100 })
    for (const invalid of [{ limit: 101 }, { page: 0 }, { userId }, { active: 'yes' }, { ruleId: ' ' }]) {
      expect(listInput.safeParse(invalid).success).toBe(false)
    }
  })

  it('create defaults priority 50, inactive, null actions and no tags', () => {
    const parsed = createChange()
    expect(parsed).toMatchObject({
      op: 'create',
      definition: {
        priority: 50, isActive: false, categoryId: 'cat-1', payeeId: null,
        projectId: null, setNotes: null, addTags: [],
      },
    })
  })

  it('requires a nonblank name of at most 120 chars and at least one action', () => {
    expect(previewInput.safeParse({ change: { op: 'create', draftId: DRAFT, definition: { name: ' ', conditions: { op: 'and', defs: [{ field: 'tag', operator: 'contains', value: 'x' }] }, categoryId: 'c' } } }).success).toBe(false)
    expect(previewInput.safeParse({ change: { op: 'create', draftId: DRAFT, definition: { name: 'x'.repeat(121), conditions: { op: 'and', defs: [{ field: 'tag', operator: 'contains', value: 'x' }] }, categoryId: 'c' } } }).success).toBe(false)
    expect(previewInput.safeParse({ change: { op: 'create', draftId: DRAFT, definition: { name: 'No action', conditions: { op: 'and', defs: [{ field: 'tag', operator: 'contains', value: 'x' }] } } } }).success).toBe(false)
    expect(previewInput.safeParse({ change: { op: 'create', draftId: DRAFT, definition: { name: 'Tags only', conditions: { op: 'and', defs: [{ field: 'tag', operator: 'contains', value: 'x' }] }, addTags: ['one'] } } }).success).toBe(true)
  })

  it('bounds notes and tags, and rejects duplicate tags', () => {
    const base = { name: 'R', conditions: { op: 'and', defs: [{ field: 'tag', operator: 'contains', value: 'x' }] }, categoryId: 'c' }
    const wrap = (definition: object) => previewInput.safeParse({ change: { op: 'create', draftId: DRAFT, definition } })
    expect(wrap({ ...base, setNotes: 'n'.repeat(1001) }).success).toBe(false)
    expect(wrap({ ...base, setNotes: 'n'.repeat(1000) }).success).toBe(true)
    expect(wrap({ ...base, addTags: ['x'.repeat(65)] }).success).toBe(false)
    expect(wrap({ ...base, addTags: Array.from({ length: 21 }, (_, i) => `t${i}`) }).success).toBe(false)
    expect(wrap({ ...base, addTags: ['dup', ' dup '] }).success).toBe(false)
    expect(wrap({ ...base, addTags: [''] }).success).toBe(false)
  })

  it('only allows preview field/operator pairs — no regex or date operators', () => {
    const withDef = (def: object) => previewInput.safeParse({
      change: { op: 'create', draftId: DRAFT, definition: { name: 'R', conditions: { op: 'and', defs: [def] }, categoryId: 'c' } },
    })
    expect(withDef({ field: 'description', operator: 'regex', value: 'a.*' }).success).toBe(false)
    expect(withDef({ field: 'date', operator: 'equals', value: '2026-01-01' }).success).toBe(false)
    expect(withDef({ field: 'notes', operator: 'contains', value: 'x' }).success).toBe(false)
    expect(withDef({ field: 'tag', operator: 'equals', value: 'x' }).success).toBe(false)
    expect(withDef({ field: 'description', operator: 'starts_with', value: 'x', extra: 1 }).success).toBe(false)
    expect(withDef({ field: 'currency', operator: 'equals', value: 'USD' }).success).toBe(true)
  })

  it('requires and + exactly one currency equals for saved amount conditions', () => {
    const amountDef = { field: 'amount', operator: 'gt', value: '5' }
    const currencyDef = { field: 'currency', operator: 'equals', value: 'USD' }
    const withDefs = (op: string, defs: object[]) => previewInput.safeParse({
      change: { op: 'create', draftId: DRAFT, definition: { name: 'R', conditions: { op, defs }, categoryId: 'c' } },
    })
    expect(withDefs('and', [currencyDef, amountDef]).success).toBe(true)
    expect(withDefs('and', [amountDef]).success).toBe(false)
    expect(withDefs('or', [currencyDef, amountDef]).success).toBe(false)
    expect(withDefs('and', [currencyDef, currencyDef, amountDef]).success).toBe(false)
    expect(withDefs('and', [{ field: 'currency', operator: 'not_equals', value: 'USD' }, amountDef]).success).toBe(false)
  })

  it('patch rejects empty patches and keeps omitted keys omitted (null stays explicit)', () => {
    expect(createChange({ workspaceId: 'p' })).toEqual(createChange({ projectId: 'p' }))
    expect(() => createChange({ workspaceId: 'p', projectId: null })).toThrow(/Conflicting/)
    const target = row()
    const withPatch = (patch: object) => previewInput.safeParse({
      change: { op: 'update', ruleId: target.id, expectedRevision: ruleRevision(target), patch },
    })
    expect(withPatch({}).success).toBe(false)
    expect(withPatch({ workspaceId: null })).toMatchObject({ success: true, data: { change: { patch: { projectId: null } } } })
    expect(withPatch({ workspaceId: null, projectId: 'p' }).success).toBe(false)
    const parsed = withPatch({ isActive: false })
    expect(parsed.success).toBe(true)
    if (parsed.success && parsed.data.change.op === 'update') {
      expect(Object.keys(parsed.data.change.patch)).toEqual(['isActive'])
    }
    const cleared = withPatch({ categoryId: null })
    expect(cleared.success).toBe(true)
    if (cleared.success && cleared.data.change.op === 'update') {
      expect(cleared.data.change.patch).toEqual({ categoryId: null })
    }
  })

  it('scope is the preview scope without conditions and rejects unknown keys', () => {
    const scope = {
      dateFrom: '2026-11-01', dateTo: '2026-11-30', accountIds: ['acc-1'],
    }
    expect(previewInput.safeParse({ change: createChange(), scope }).success).toBe(true)
    expect(previewInput.safeParse({ change: createChange(), scope: { ...scope, conditions: { op: 'and', defs: [] } } }).success).toBe(false)
    expect(previewInput.safeParse({ change: createChange(), scope: { ...scope, userId } }).success).toBe(false)
    expect(runInput.safeParse({ scope, ruleId: 'rule-1', expectedRevision: 'a'.repeat(64), requestId: REQUEST }).success).toBe(true)
    expect(runInput.safeParse({ ruleId: 'rule-1', expectedRevision: 'a'.repeat(64), requestId: REQUEST }).success).toBe(false)
  })

  it('apply requires a hex previewHash, ISO expiresAt and UUID requestId', () => {
    const valid = {
      change: createChange(), previewHash: 'b'.repeat(64),
      expiresAt: '2026-12-18T12:00:00.000Z', requestId: REQUEST.toUpperCase(),
    }
    expect(applyInput.parse(valid).requestId).toBe(REQUEST)
    for (const invalid of [
      { ...valid, previewHash: 'nope' },
      { ...valid, expiresAt: '2026-12-18' },
      { ...valid, requestId: 'not-a-uuid' },
      { ...valid, userId },
    ]) expect(applyInput.safeParse(invalid).success).toBe(false)
  })
})

describe('ruleRevision', () => {
  it('is a hex digest of definition, ID and updatedAt, stable across JSON key order', () => {
    const a = row()
    const reordered = row({
      conditions: { all: [{ value: 'ACME', operator: 'contains', field: 'description' }] },
    })
    expect(ruleRevision(a)).toMatch(/^[0-9a-f]{64}$/)
    expect(ruleRevision(a)).toBe(ruleRevision(reordered))
    expect(ruleRevision(a)).toBe(ruleRevision(row({ createdAt: new Date('2030-01-01') })))
  })

  it('changes with definition, ID or updatedAt', () => {
    const a = row()
    expect(ruleRevision(a)).not.toBe(ruleRevision(row({ priority: 51 })))
    expect(ruleRevision(a)).not.toBe(ruleRevision(row({ id: 'rule-2' })))
    expect(ruleRevision(a)).not.toBe(ruleRevision(row({ updatedAt: new Date(epoch.getTime() + 1000) })))
    expect(ruleRevision(a)).not.toBe(ruleRevision(row({ addTags: ['x'] })))
  })
})

describe('assertEvaluable', () => {
  it('passes active rules the engine can evaluate as stored (including legacy date/amount forms)', () => {
    expect(() => assertEvaluable([
      row(),
      row({ id: 'rule-amount', conditions: { all: [{ field: 'amount', operator: 'between', value: [1, 10] }] } }),
      row({ id: 'rule-date', conditions: { any: [{ field: 'month', operator: 'equals', value: '2026-11' }] } }),
    ])).not.toThrow()
  })

  it('fails active regex rules closed, identifying the blocker by rule ID', () => {
    const regexRow = row({ id: 'rule-regex', conditions: { all: [{ field: 'description', operator: 'regex', value: 'a.*z' }] } })
    expect(() => assertEvaluable([row(), regexRow])).toThrow(FinanceInputError)
    expect(() => assertEvaluable([regexRow])).toThrow(/rule-regex.*regex/)
  })

  it('ignores paused unsafe rules so they can be removed', () => {
    const paused = row({
      isActive: false,
      conditions: { all: [{ field: 'description', operator: 'regex', value: 'a.*z' }] },
    })
    expect(() => assertEvaluable([paused])).not.toThrow()
  })

  it('fails malformed or unknown active conditions', () => {
    const bad: CategorizationRule[] = [
      row({ conditions: { all: [], any: [] } }),
      row({ conditions: { all: [{ field: 'description', operator: 'regex', value: 'x' }], any: [] } }),
      row({ conditions: {} }),
      row({ conditions: null }),
      row({ conditions: { all: [{ field: 'unknownField', operator: 'contains', value: 'x' }] } }),
      row({ conditions: { all: [{ field: 'description', operator: 'teleports', value: 'x' }] } }),
      row({ conditions: { all: [{ field: 'amount', operator: 'gt', value: 'lots' }] } }),
      row({ conditions: { all: [{ field: 'tag', operator: 'starts_with', value: 'x' }] } }),
    ] as unknown as CategorizationRule[]
    for (const badRow of bad) {
      expect(() => assertEvaluable([badRow])).toThrow(FinanceInputError)
    }
  })
})

describe('listRules', () => {
  const stored = [
    row({ id: 'rule-2', priority: 60, projectId: 'proj-1' }),
    row({ id: 'rule-1', priority: 40 }),
    row({
      id: 'rule-3', priority: 60, isActive: false,
      conditions: { all: [{ field: 'description', operator: 'regex', value: 'a.*' }] },
    }),
  ]

  beforeEach(() => {
    mocks.ruleFindFirst.mockResolvedValue({ id: 'rule-1' })
    mocks.projectFindMany.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
      where.id.in.filter(id => id === 'proj-1').map(id => ({ id })))
    mocks.ruleFindMany.mockImplementation(async ({ take, skip }: { take: number; skip: number }) =>
      [...stored].sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : 1)).slice(skip, skip + take))
  })

  it('returns evaluation order with revision, projectId alias and editability', async () => {
    const result = await listRules(userId, listInput.parse({ limit: 2 }))
    expect(mocks.ruleFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId },
      orderBy: [{ priority: 'asc' }, { id: 'asc' }],
      skip: 0, take: 3,
    }))
    expect(result.items.map(item => item.id)).toEqual(['rule-1', 'rule-2'])
    expect(result.nextPage).toBe(2)
    expect(result.items[0]).toMatchObject({ revision: ruleRevision(stored[1]), editable: true, projectId: null })
    expect(result.items[1]).toMatchObject({ projectId: 'proj-1', editable: true })
  })

  it('marks app-only definitions uneditable and filters by active', async () => {
    const third = await listRules(userId, listInput.parse({ page: 2, limit: 2 }))
    expect(third.items).toHaveLength(1)
    expect(third.items[0]).toMatchObject({ id: 'rule-3', editable: false })

    await listRules(userId, listInput.parse({ active: false }))
    expect(mocks.ruleFindMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { userId, isActive: false },
    }))
  })

  it('marks a legacy category label (no categoryId) uneditable', async () => {
    mocks.ruleFindMany.mockResolvedValueOnce([row({ categoryId: null, categoryName: 'Legacy Fees' })])
    const result = await listRules(userId, listInput.parse({}))
    expect(result.items[0].editable).toBe(false)
  })

  it('nulls a foreign projectId in the live list but keeps the raw revision', async () => {
    const foreign = row({ projectId: 'proj-foreign' })
    mocks.ruleFindMany.mockResolvedValueOnce([foreign])
    const result = await listRules(userId, listInput.parse({}))
    expect(result.items[0].projectId).toBeNull()
    expect(result.items[0].revision).toBe(ruleRevision(foreign))
    expect(JSON.stringify(result)).not.toContain('proj-foreign')
  })

  it('treats a missing or foreign ruleId as Record not found', async () => {
    mocks.ruleFindFirst.mockResolvedValueOnce(null)
    await expect(listRules(userId, listInput.parse({ ruleId: 'rule-x' }))).rejects.toThrow('Record not found.')
    expect(mocks.ruleFindMany).not.toHaveBeenCalled()
  })
})

describe('prepareChange', () => {
  it('creates a deterministic proposed row with derived labels and resolved targets', async () => {
    const { db } = fakeDb()
    const first = await prepareChange(db, userId, createChange({ payeeId: 'pay-1', projectId: 'proj-1' }), [])
    const second = await prepareChange(db, userId, createChange({ payeeId: 'pay-1', projectId: 'proj-1' }), [])
    const otherDraft = await prepareChange(db, userId, change({
      op: 'create', draftId: REQUEST,
      definition: { name: 'Other', conditions: { op: 'and', defs: [{ field: 'tag', operator: 'contains', value: 'x' }] }, categoryId: 'cat-1' },
    }), [])

    expect(first.before).toBeNull()
    expect(first.after).toMatchObject({
      userId, name: 'ACME hosting', priority: 50, isActive: false,
      categoryId: 'cat-1', categoryName: 'Software', payeeId: 'pay-1', projectId: 'proj-1',
      setNotes: null, addTags: [],
      conditions: { all: [{ field: 'description', operator: 'contains', value: 'ACME' }] },
    })
    expect(first.after!.id).toMatch(/^mcp-[0-9a-f]{64}$/)
    expect(first.after!.id).toBe(second.after!.id)
    expect(first.after!.id).not.toBe(otherDraft.after!.id)
    expect(first.after!.createdAt).toEqual(new Date(0))
    expect(first.after!.updatedAt).toEqual(new Date(0))
    expect(first.targets).toEqual({
      category: { id: 'cat-1', name: 'Software' },
      payee: { id: 'pay-1', name: 'ACME Inc' },
      project: { id: 'proj-1', name: 'Client work' },
      businessType: 'freelance',
    })
  })

  it('refuses a proposed-ID collision and is owner-bound', async () => {
    const { db } = fakeDb()
    const created = await prepareChange(db, userId, createChange(), [])
    await expect(prepareChange(db, userId, createChange(), [created.after!])).rejects.toThrow(FinanceInputError)
    const otherOwner = await prepareChange(db, 'user-2', createChange(), [])
    expect(otherOwner.after!.id).not.toBe(created.after!.id)
  })

  it('converts amount conditions to stored numbers behind the currency guard', async () => {
    const { db } = fakeDb()
    const created = await prepareChange(db, userId, createChange({
      conditions: {
        op: 'and',
        defs: [
          { field: 'currency', operator: 'equals', value: 'USD' },
          { field: 'amount', operator: 'lt', value: '-12.50' },
        ],
      },
    }), [])
    expect(created.after!.conditions).toEqual({
      all: [
        { field: 'currency', operator: 'equals', value: 'USD' },
        { field: 'amount', operator: 'lt', value: -12.5 },
      ],
    })
  })

  it('rejects missing or foreign targets without leaking labels', async () => {
    const { db, raw } = fakeDb({ category: null })
    await expect(prepareChange(db, userId, createChange(), [])).rejects.toThrow('Record not found.')
    expect(raw.category.findFirst).toHaveBeenCalledWith({ where: { id: 'cat-1', userId }, select: { id: true, name: true } })

    const { db: payeeDb } = fakeDb({ payee: null })
    await expect(prepareChange(payeeDb, userId, createChange({ payeeId: 'pay-x' }), [])).rejects.toThrow('Record not found.')
  })

  it('rejects a touched project the business type cannot use', async () => {
    const { db } = fakeDb({
      businessType: 'property',
      project: { id: 'proj-1', name: 'Client work', type: 'CLIENT', accountingRole: 'STANDARD', isActive: true },
    })
    await expect(prepareChange(db, userId, createChange({ projectId: 'proj-1' }), [])).rejects.toThrow(/assignment is unavailable/)
  })

  it('updates by revision, preserving untouched fields and timestamps', async () => {
    const { db } = fakeDb()
    const before = row({ setNotes: 'keep me', addTags: ['old'] })
    const result = await prepareChange(db, userId, change({
      op: 'update', ruleId: before.id, expectedRevision: ruleRevision(before), patch: { priority: 40 },
    }), [before])
    expect(result.before).toBe(before)
    expect(result.after).toMatchObject({ priority: 40, setNotes: 'keep me', addTags: ['old'], categoryName: 'Software' })
    expect(result.after!.updatedAt).toBe(before.updatedAt)
    expect(result.after!.conditions).toBe(before.conditions)
  })

  it('allows pausing a regex rule without rewriting its conditions or validating untouched targets', async () => {
    const before = row({
      conditions: { any: [{ field: 'description', operator: 'regex', value: 'a.*z' }] },
      categoryId: 'cat-gone',
    })
    const { db, raw } = fakeDb({ category: null })
    const result = await prepareChange(db, userId, change({
      op: 'update', ruleId: before.id, expectedRevision: ruleRevision(before), patch: { isActive: false },
    }), [before])
    expect(result.after).toMatchObject({ isActive: false, categoryId: 'cat-gone', categoryName: 'Software' })
    expect(result.after!.conditions).toBe(before.conditions)
    expect(raw.category.findFirst).toHaveBeenCalledTimes(1)
  })

  it('pausing keeps the raw prepared targets for preview hashing (projection is public-only)', async () => {
    const before = row({ projectId: 'proj-foreign' })
    const { db } = fakeDb({ project: null })
    const result = await prepareChange(db, userId, change({
      op: 'update', ruleId: before.id, expectedRevision: ruleRevision(before), patch: { isActive: false },
    }), [before])
    expect(result.after).toMatchObject({ isActive: false })
    // Raw prepared target is preserved exactly as resolved; the service
    // projects it for public preview output without touching the hash input.
    expect(result.targets).toMatchObject({ project: { id: 'proj-foreign', name: null } })
  })

  it('refuses to reactivate unsupported predicates or an ineligible project through a toggle', async () => {
    const { db } = fakeDb({ project: null })
    for (const before of [
      row({ isActive: false, projectId: 'stale-project' }),
      row({ isActive: false, conditions: { any: [{ field: 'description', operator: 'regex', value: 'x' }] } }),
      row({ isActive: false, categoryId: null, categoryName: 'Legacy' }),
    ]) {
      await expect(prepareChange(db, userId, change({
        op: 'update', ruleId: before.id, expectedRevision: ruleRevision(before), patch: { isActive: true },
      }), [before])).rejects.toThrow(FinanceInputError)
    }
  })

  it('allows explicitly replacing unsupported conditions as a whole unit', async () => {
    const before = row({ conditions: { all: [{ field: 'description', operator: 'regex', value: 'a.*z' }] } })
    const { db } = fakeDb()
    const result = await prepareChange(db, userId, change({
      op: 'update', ruleId: before.id, expectedRevision: ruleRevision(before),
      patch: { conditions: { op: 'or', defs: [{ field: 'description', operator: 'contains', value: 'ACME' }] } },
    }), [before])
    expect(result.after!.conditions).toEqual({ any: [{ field: 'description', operator: 'contains', value: 'ACME' }] })
  })

  it('explicit null removes an action; clearing the last action or a no-op patch is refused', async () => {
    const { db } = fakeDb()
    const before = row({ payeeId: 'pay-1' })
    const cleared = await prepareChange(db, userId, change({
      op: 'update', ruleId: before.id, expectedRevision: ruleRevision(before), patch: { categoryId: null },
    }), [before])
    expect(cleared.after).toMatchObject({ categoryId: null, categoryName: '', payeeId: 'pay-1' })
    expect(cleared.targets).toMatchObject({ category: null, payee: { id: 'pay-1', name: 'ACME Inc' } })

    const onlyCategory = row({ id: 'rule-only' })
    await expect(prepareChange(db, userId, change({
      op: 'update', ruleId: onlyCategory.id, expectedRevision: ruleRevision(onlyCategory), patch: { categoryId: null },
    }), [onlyCategory])).rejects.toThrow(FinanceInputError)

    await expect(prepareChange(db, userId, change({
      op: 'update', ruleId: before.id, expectedRevision: ruleRevision(before), patch: { priority: 50 },
    }), [before])).rejects.toThrow(/does not alter/)
  })

  it('enforces expectedRevision and owned-row lookup for update and delete', async () => {
    const { db } = fakeDb()
    const before = row()
    const stale = 'f'.repeat(64)
    await expect(prepareChange(db, userId, change({
      op: 'update', ruleId: before.id, expectedRevision: stale, patch: { priority: 1 },
    }), [before])).rejects.toThrow(FinanceInputError)
    await expect(prepareChange(db, userId, change({
      op: 'delete', ruleId: 'missing', expectedRevision: ruleRevision(before),
    }), [before])).rejects.toThrow('Record not found.')
  })

  it('deletes by revision with no target resolution', async () => {
    const before = row({ conditions: { all: [{ field: 'description', operator: 'regex', value: 'a.*' }] } })
    const { db, raw } = fakeDb()
    const result = await prepareChange(db, userId, change({
      op: 'delete', ruleId: before.id, expectedRevision: ruleRevision(before),
    }), [before])
    expect(result.before).toBe(before)
    expect(result.after).toBeNull()
    expect(result.targets).toEqual({ category: null, payee: null, project: null, businessType: null })
    expect(raw.category.findFirst).not.toHaveBeenCalled()
    expect(raw.userPreference.findUnique).not.toHaveBeenCalled()
  })

  it('wraps a malformed change that bypassed the tool schema as FinanceInputError', async () => {
    const { db } = fakeDb()
    const raw = { op: 'create', draftId: DRAFT, definition: { name: 'x' } } as unknown as SavedRuleChange
    await expect(prepareChange(db, userId, raw, [])).rejects.toThrow(FinanceInputError)
  })
})
