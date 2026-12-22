import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod/v4'

const mocks = vi.hoisted(() => ({
  findProject: vi.fn(),
  listJobs: vi.fn(),
  listTimeEntries: vi.fn(),
  listQuotes: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({ prisma: {
  project: { findFirst: mocks.findProject },
  job: { findMany: mocks.listJobs },
  timeEntry: { findMany: mocks.listTimeEntries },
  quote: { findMany: mocks.listQuotes },
} }))

import { jobListSchema, listJobs, quoteListSchema, timeEntryListSchema } from './studio-data'

const userId = 'user_owner'

function inputProperties(schema: z.ZodType) {
  const json = z.toJSONSchema(schema, { io: 'input' }) as { properties?: Record<string, { description?: string }> }
  return json.properties ?? {}
}

describe('studio schemas: deprecated workspaceId alias', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.findProject.mockResolvedValue({ id: 'proj-1' })
    mocks.listJobs.mockResolvedValue([])
    mocks.listTimeEntries.mockResolvedValue([])
    mocks.listQuotes.mockResolvedValue([])
  })

  it.each([
    ['jobListSchema', jobListSchema],
    ['timeEntryListSchema', timeEntryListSchema],
    ['quoteListSchema', quoteListSchema],
  ] as const)('%s canonicalizes workspaceId to projectId and drops the alias', (_label, schema) => {
    const parsed = schema.parse({ workspaceId: 'proj-1' })
    expect(parsed).toMatchObject({ projectId: 'proj-1' })
    expect(parsed).not.toHaveProperty('workspaceId')
  })

  it.each([
    ['jobListSchema', jobListSchema],
    ['timeEntryListSchema', timeEntryListSchema],
    ['quoteListSchema', quoteListSchema],
  ] as const)('%s accepts projectId alone, both equal, and neither', (_label, schema) => {
    expect(schema.parse({ projectId: 'proj-1' })).toMatchObject({ projectId: 'proj-1' })
    expect(schema.parse({ projectId: 'proj-1', workspaceId: 'proj-1' })).toMatchObject({ projectId: 'proj-1' })
    const neither = schema.parse({})
    expect(neither).not.toHaveProperty('projectId')
    expect(neither).not.toHaveProperty('workspaceId')
  })

  it.each([
    ['jobListSchema', jobListSchema],
    ['timeEntryListSchema', timeEntryListSchema],
    ['quoteListSchema', quoteListSchema],
  ] as const)('%s rejects conflicting projectId/workspaceId', (_label, schema) => {
    const result = schema.safeParse({ projectId: 'proj-1', workspaceId: 'proj-2' })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues[0]?.message).toMatch(/conflicting/i)
  })

  it('exposes projectId and the deprecated workspaceId in the input JSON Schema', () => {
    for (const schema of [jobListSchema, timeEntryListSchema, quoteListSchema]) {
      const properties = inputProperties(schema)
      expect(properties.projectId).toBeDefined()
      expect(properties.workspaceId?.description).toMatch(/deprecat/i)
    }
  })

  it('listJobs filters by the canonicalized alias exactly like projectId', async () => {
    await listJobs(userId, jobListSchema.parse({ workspaceId: 'proj-1' }))
    expect(mocks.findProject).toHaveBeenCalledWith({
      where: { id: 'proj-1', userId }, select: { id: true },
    })
    const where = mocks.listJobs.mock.calls[0][0].where
    expect(where.AND).toContainEqual({ clientProfile: { projectId: 'proj-1' } })
  })
})
