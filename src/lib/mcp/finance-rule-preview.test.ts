import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod/v4'
import { normalizeRuleRequest } from '@/lib/finance/ledger-change-sets/policy'

const mocks = vi.hoisted(() => ({
  listAccounts: vi.fn(),
  listTransactions: vi.fn(),
  findProject: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({ prisma: {
  account: { findMany: mocks.listAccounts },
  transaction: { findMany: mocks.listTransactions },
  project: { findFirst: mocks.findProject },
} }))

import { previewCategorizationRule, ruleChangeSetInput, rulePreviewSchema } from './finance-rule-preview'

const userId = 'user_owner'
const base = {
  dateFrom: '2026-01-01', dateTo: '2026-01-31', accountIds: ['acct-1'],
  conditions: { op: 'and' as const, defs: [{ field: 'description' as const, operator: 'contains' as const, value: 'coffee' }] },
}
const changeSetBase = {
  ...base, targetCategoryId: 'cat-1', requestId: '123e4567-e89b-42d3-a456-426614174000',
}

function inputProperties(schema: z.ZodType) {
  const json = z.toJSONSchema(schema, { io: 'input' }) as { properties?: Record<string, { description?: string }> }
  return json.properties ?? {}
}

describe('rule preview schemas: deprecated workspaceId alias', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.listAccounts.mockResolvedValue([{ id: 'acct-1' }])
    mocks.listTransactions.mockResolvedValue([])
    mocks.findProject.mockResolvedValue({ id: 'proj-1' })
  })

  it.each([
    ['rulePreviewSchema', rulePreviewSchema, base],
    ['ruleChangeSetInput', ruleChangeSetInput, changeSetBase],
  ] as const)('%s canonicalizes workspaceId (incl. null) to projectId and drops the alias', (_label, schema, input) => {
    const parsed = schema.parse({ ...input, workspaceId: 'proj-1' })
    expect(parsed.projectId).toBe('proj-1')
    expect(parsed).not.toHaveProperty('workspaceId')

    const unassigned = schema.parse({ ...input, workspaceId: null })
    expect(unassigned.projectId).toBeNull()
    expect(unassigned).not.toHaveProperty('workspaceId')
  })

  it.each([
    ['rulePreviewSchema', rulePreviewSchema, base],
    ['ruleChangeSetInput', ruleChangeSetInput, changeSetBase],
  ] as const)('%s accepts projectId alone, both equal, and neither', (_label, schema, input) => {
    expect(schema.parse({ ...input, projectId: 'proj-1' }).projectId).toBe('proj-1')
    expect(schema.parse({ ...input, projectId: 'proj-1', workspaceId: 'proj-1' }).projectId).toBe('proj-1')
    expect(schema.parse({ ...input, projectId: null, workspaceId: null }).projectId).toBeNull()
    const neither = schema.parse(input)
    expect(neither).not.toHaveProperty('projectId')
    expect(neither).not.toHaveProperty('workspaceId')
  })

  it.each([
    ['rulePreviewSchema', rulePreviewSchema, base],
    ['ruleChangeSetInput', ruleChangeSetInput, changeSetBase],
  ] as const)('%s rejects conflicting values, including null against a string', (_label, schema, input) => {
    for (const fields of [
      { projectId: 'proj-1', workspaceId: 'proj-2' },
      { projectId: null, workspaceId: 'proj-1' },
      { projectId: 'proj-1', workspaceId: null },
    ]) {
      const result = schema.safeParse({ ...input, ...fields })
      expect(result.success).toBe(false)
      if (!result.success) expect(result.error.issues[0]?.message).toMatch(/conflicting/i)
    }
  })

  it('exposes projectId and the deprecated workspaceId in the input JSON Schema', () => {
    for (const schema of [rulePreviewSchema, ruleChangeSetInput]) {
      const properties = inputProperties(schema)
      expect(properties.projectId).toBeDefined()
      expect(properties.workspaceId?.description).toMatch(/deprecat/i)
    }
  })

  it('previewCategorizationRule scopes by the canonicalized alias exactly like projectId', async () => {
    const result = await previewCategorizationRule(userId, rulePreviewSchema.parse({ ...base, workspaceId: 'proj-1' }))
    expect(result.scope).toMatchObject({ projectId: 'proj-1' })
    expect(result.scope).not.toHaveProperty('workspaceId')
    expect(mocks.findProject).toHaveBeenCalledWith({
      where: { id: 'proj-1', userId }, select: { id: true },
    })
    const where = mocks.listTransactions.mock.calls[0][0].where
    expect(where.projectId).toBe('proj-1')
    expect(where.project).toEqual({ userId })
  })

  it('keeps the change-set request fingerprint identical across spellings', () => {
    const viaAlias = ruleChangeSetInput.parse({ ...changeSetBase, workspaceId: 'proj-1' })
    const viaCanonical = ruleChangeSetInput.parse({ ...changeSetBase, projectId: 'proj-1' })
    expect(normalizeRuleRequest(viaAlias).requestHash).toBe(normalizeRuleRequest(viaCanonical).requestHash)

    const nullAlias = ruleChangeSetInput.parse({ ...changeSetBase, workspaceId: null })
    const nullCanonical = ruleChangeSetInput.parse({ ...changeSetBase, projectId: null })
    expect(normalizeRuleRequest(nullAlias).requestHash).toBe(normalizeRuleRequest(nullCanonical).requestHash)
    // The alias must not collapse into the omitted-project fingerprint.
    expect(normalizeRuleRequest(nullAlias).requestHash)
      .not.toBe(normalizeRuleRequest(ruleChangeSetInput.parse(changeSetBase)).requestHash)
  })
})
