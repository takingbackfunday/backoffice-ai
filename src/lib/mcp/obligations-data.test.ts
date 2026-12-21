import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod/v4'

const mocks = vi.hoisted(() => ({
  findProject: vi.fn(),
  findVendor: vi.fn(),
  listInvoices: vi.fn(),
  createBill: vi.fn(),
}))
vi.mock('@/lib/prisma', () => ({ prisma: {
  project: { findFirst: mocks.findProject },
  vendor: { findFirst: mocks.findVendor },
  invoice: { findMany: mocks.listInvoices },
  bill: { create: mocks.createBill },
} }))

import {
  createDirectBill, createDirectBillSchema, invoiceListSchema, listInvoices, workOrderListSchema,
} from './obligations-data'

const userId = 'user_owner'

function inputProperties(schema: z.ZodType) {
  const json = z.toJSONSchema(schema, { io: 'input' }) as { properties?: Record<string, { description?: string }> }
  return json.properties ?? {}
}

const billBase = { vendorId: 'vendor-1', amount: '25.00', issueDate: '2026-01-15' }

describe('obligations schemas: deprecated workspaceId alias', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.findProject.mockResolvedValue({ id: 'proj-1' })
    mocks.findVendor.mockResolvedValue({ id: 'vendor-1' })
    mocks.listInvoices.mockResolvedValue([])
    mocks.createBill.mockResolvedValue({
      id: 'bill-1', billNumber: null, status: 'RECEIVED', source: 'MANUAL', amount: '25.00',
      issueDate: new Date('2026-01-15T00:00:00Z'), dueDate: null, paidDate: null, notes: null,
      workOrderId: null, projectId: 'proj-1', vendorId: 'vendor-1',
      vendor: { id: 'vendor-1', name: 'Vendor' },
    })
  })

  it.each([
    ['invoiceListSchema', invoiceListSchema],
    ['workOrderListSchema', workOrderListSchema],
  ] as const)('%s canonicalizes workspaceId to projectId and drops the alias', (_label, schema) => {
    const parsed = schema.parse({ workspaceId: 'proj-1' })
    expect(parsed).toMatchObject({ projectId: 'proj-1' })
    expect(parsed).not.toHaveProperty('workspaceId')
    expect(schema.parse({ projectId: 'proj-1' })).toMatchObject({ projectId: 'proj-1' })
    expect(schema.parse({ projectId: 'proj-1', workspaceId: 'proj-1' })).toMatchObject({ projectId: 'proj-1' })
    const neither = schema.parse({})
    expect(neither).not.toHaveProperty('projectId')
    expect(neither).not.toHaveProperty('workspaceId')
  })

  it.each([
    ['invoiceListSchema', invoiceListSchema],
    ['workOrderListSchema', workOrderListSchema],
  ] as const)('%s rejects conflicting projectId/workspaceId', (_label, schema) => {
    const result = schema.safeParse({ projectId: 'proj-1', workspaceId: 'proj-2' })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues[0]?.message).toMatch(/conflicting/i)
  })

  it('listInvoices checks and filters by the canonicalized alias exactly like projectId', async () => {
    await listInvoices(userId, invoiceListSchema.parse({ workspaceId: 'proj-1' }))
    expect(mocks.findProject).toHaveBeenCalledWith({
      where: { id: 'proj-1', userId }, select: { id: true },
    })
    const where = mocks.listInvoices.mock.calls[0][0].where
    expect(where.AND).toContainEqual({ OR: [
      { clientProfile: { projectId: 'proj-1' } },
      { lease: { unit: { propertyProfile: { projectId: 'proj-1' } } } },
      { applicant: { propertyProfile: { projectId: 'proj-1' } } },
    ] })
  })

  describe('createDirectBillSchema (required projectId)', () => {
    it('accepts either spelling alone and drops the alias', () => {
      for (const input of [{ projectId: 'proj-1' }, { workspaceId: 'proj-1' }]) {
        const parsed = createDirectBillSchema.parse({ ...billBase, ...input })
        expect(parsed.projectId).toBe('proj-1')
        expect(parsed).not.toHaveProperty('workspaceId')
      }
      expect(createDirectBillSchema.parse({ ...billBase, projectId: 'proj-1', workspaceId: 'proj-1' }).projectId)
        .toBe('proj-1')
    })

    it('still requires a project: neither spelling, or null, is rejected', () => {
      expect(createDirectBillSchema.safeParse(billBase).success).toBe(false)
      expect(createDirectBillSchema.safeParse({ ...billBase, projectId: null }).success).toBe(false)
      expect(createDirectBillSchema.safeParse({ ...billBase, workspaceId: null }).success).toBe(false)
    })

    it('rejects conflicting spellings', () => {
      const result = createDirectBillSchema.safeParse({ ...billBase, projectId: 'proj-1', workspaceId: 'proj-2' })
      expect(result.success).toBe(false)
      if (!result.success) expect(result.error.issues[0]?.message).toMatch(/conflicting/i)
    })

    it('exposes both spellings in the input JSON Schema; the output schema is canonical and requires projectId', () => {
      const input = inputProperties(createDirectBillSchema)
      expect(input.projectId).toBeDefined()
      expect(input.workspaceId?.description).toMatch(/deprecat/i)
      const output = z.toJSONSchema(createDirectBillSchema, { io: 'output' }) as {
        properties?: Record<string, unknown>; required?: string[]
      }
      expect(output.properties).not.toHaveProperty('workspaceId')
      expect(output.required).toContain('projectId')
    })

    it('creates the bill under the canonicalized alias project', async () => {
      const created = await createDirectBill(userId, createDirectBillSchema.parse({ ...billBase, workspaceId: 'proj-1' }))
      expect(created.projectId).toBe('proj-1')
      expect(mocks.findProject).toHaveBeenCalledWith({
        where: { id: 'proj-1', userId }, select: { id: true },
      })
      expect(mocks.createBill.mock.calls[0][0].data).toMatchObject({ vendorId: 'vendor-1', projectId: 'proj-1' })
    })
  })
})
