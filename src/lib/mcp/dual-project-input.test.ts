import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod/v4'

vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import {
  createBalanceItemSchema,
  createDebtSchema,
  createFinancialStatementSetSchema,
  updateBalanceItemSchema,
  updateDebtSchema,
  updateFinancialStatementSetSchema,
} from './financial-statements-data'
import {
  applyAllocationSchema,
  createTaxCloseSchema,
  previewAllocationSchema,
  previewOverheadProrationSchema,
  updateTaxCloseSchema,
} from './tax-close-data'
import { createMileageTripSchema, listMileageTripsSchema, summarizeMileageSchema } from './mileage-data'
import { createFixedAssetSchema, listFixedAssetsSchema } from './fixed-assets-data'
import { setTransactionSplitsSchema, splitLineInput } from './ledger-splits-data'

/** Collect every `properties` map in a JSON Schema, including nested/$defs entries. */
function collectProperties(node: unknown, into: Record<string, { description?: string }> = {}): Record<string, { description?: string }> {
  if (!node || typeof node !== 'object') return into
  if (Array.isArray(node)) {
    for (const entry of node) collectProperties(entry, into)
    return into
  }
  const record = node as Record<string, unknown>
  if (record.properties && typeof record.properties === 'object' && !Array.isArray(record.properties)) {
    for (const [key, value] of Object.entries(record.properties as Record<string, unknown>)) {
      if (value && typeof value === 'object') into[key] = value as { description?: string }
    }
  }
  for (const value of Object.values(record)) collectProperties(value, into)
  return into
}

function inputProperties(schema: z.ZodType, ...keys: string[]) {
  const properties = collectProperties(z.toJSONSchema(schema, { io: 'input' }))
  for (const key of keys) expect(properties[key], `input JSON Schema should declare ${key}`).toBeDefined()
  return properties
}

describe('dual project/workspace input schemas', () => {
  it('maps canonical fields to the legacy service keys and drops the canonical keys', () => {
    const set = createFinancialStatementSetSchema.parse({
      entityName: 'GMAS', fiscalYear: 2026, asOfDate: '2026-03-31', accountIds: ['acct-1'], personalProjectIds: ['proj-1'],
    })
    expect(set).toMatchObject({ personalWorkspaceIds: ['proj-1'] })
    expect(set).not.toHaveProperty('personalProjectIds')

    const updatedSet = updateFinancialStatementSetSchema.parse({ setId: 'set-1', personalProjectIds: ['proj-2'] })
    expect(updatedSet).toMatchObject({ personalWorkspaceIds: ['proj-2'] })
    expect(updatedSet).not.toHaveProperty('personalProjectIds')

    const debt = createDebtSchema.parse({ creditor: 'Bank', kind: 'MORTGAGE', projectId: 'proj-1' })
    expect(debt).toMatchObject({ workspaceId: 'proj-1' })
    expect(debt).not.toHaveProperty('projectId')

    const updatedDebt = updateDebtSchema.parse({ id: 'debt-1', projectId: null })
    expect(updatedDebt).toMatchObject({ workspaceId: null })
    expect(updatedDebt).not.toHaveProperty('projectId')

    const item = createBalanceItemSchema.parse({
      kind: 'OTHER_ASSET', label: 'Item', date: '2025-01-15', amount: '10.00', projectId: 'proj-1',
    })
    expect(item).toMatchObject({ workspaceId: 'proj-1' })
    expect(item).not.toHaveProperty('projectId')

    const updatedItem = updateBalanceItemSchema.parse({ id: 'item-1', projectId: 'proj-2' })
    expect(updatedItem).toMatchObject({ workspaceId: 'proj-2' })
    expect(updatedItem).not.toHaveProperty('projectId')
  })

  it('maps canonical fields in tax-close schemas, including nested allocation lines', () => {
    const created = createTaxCloseSchema.parse({ taxYear: 2025, projectId: 'proj-1', accountIds: ['acct-1'] })
    expect(created).toMatchObject({ workspaceId: 'proj-1' })
    expect(created).not.toHaveProperty('projectId')

    const updated = updateTaxCloseSchema.parse({
      closeId: 'close-1', expectedUpdatedAt: '2025-01-01T00:00:00.000Z', projectId: null,
    })
    expect(updated).toMatchObject({ workspaceId: null })
    expect(updated).not.toHaveProperty('projectId')

    const preview = previewAllocationSchema.parse({
      closeId: 'close-1', transactionId: 'tx-1',
      lines: [{ amountCents: 100, treatment: 'expense', projectId: 'proj-1' }],
    })
    expect(preview.lines[0]).toMatchObject({ workspaceId: 'proj-1' })
    expect(preview.lines[0]).not.toHaveProperty('projectId')

    const applied = applyAllocationSchema.parse({
      closeId: 'close-1', transactionId: 'tx-1', expectedRevision: 0, idempotencyKey: 'key-1',
      lines: [{ amountCents: 100, treatment: 'expense', workspaceId: 'proj-1' }],
    })
    expect(applied.lines[0]).toMatchObject({ workspaceId: 'proj-1' })

    const proration = previewOverheadProrationSchema.parse({ closeId: 'close-1', targetProjectIds: ['proj-1', 'proj-2'] })
    expect(proration).toMatchObject({ targetWorkspaceIds: ['proj-1', 'proj-2'] })
    expect(proration).not.toHaveProperty('targetProjectIds')
  })

  it('maps canonical fields in mileage, fixed-asset and ledger-split schemas', () => {
    expect(listMileageTripsSchema.parse({ projectId: 'proj-1' })).toMatchObject({ workspaceId: 'proj-1' })
    expect(listMileageTripsSchema.parse({ projectId: null })).toMatchObject({ workspaceId: null })
    expect(summarizeMileageSchema.parse({ projectId: 'proj-1' })).toMatchObject({ workspaceId: 'proj-1' })

    const trip = createMileageTripSchema.parse({
      projectId: 'proj-1', date: '2025-06-15', origin: 'Office', destination: 'Property',
      purpose: 'Visit', miles: '12.34', vehicleLabel: 'Van',
    })
    expect(trip).toMatchObject({ workspaceId: 'proj-1' })
    expect(trip).not.toHaveProperty('projectId')

    expect(listFixedAssetsSchema.parse({ projectId: null })).toMatchObject({ workspaceId: null })
    const asset = createFixedAssetSchema.parse({
      name: 'Boiler', projectId: 'proj-1', assetClass: 'RENTAL_PERSONAL_PROPERTY',
      placedInServiceDate: '2024-01-01', costBasisCents: 100_000,
    })
    expect(asset).toMatchObject({ workspaceId: 'proj-1' })
    expect(asset).not.toHaveProperty('projectId')

    const line = splitLineInput.parse({ amount: '10.00', projectId: 'proj-1' })
    expect(line).toMatchObject({ workspaceId: 'proj-1' })
    expect(line).not.toHaveProperty('projectId')

    const splits = setTransactionSplitsSchema.parse({
      transactionId: 'tx-1', expectedSplitRevision: 0, idempotencyKey: 'key-1',
      lines: [{ amount: '10.00', projectId: 'proj-1' }],
    })
    expect(splits.lines[0]).toMatchObject({ workspaceId: 'proj-1' })
    expect(splits.lines[0]).not.toHaveProperty('projectId')
  })

  it('still accepts the deprecated legacy fields on their own', () => {
    expect(createDebtSchema.parse({ creditor: 'Bank', kind: 'MORTGAGE', workspaceId: 'proj-1' }))
      .toMatchObject({ workspaceId: 'proj-1' })
    expect(createTaxCloseSchema.parse({ taxYear: 2025, workspaceId: null, accountIds: ['acct-1'] }))
      .toMatchObject({ workspaceId: null })
    expect(previewOverheadProrationSchema.parse({ closeId: 'close-1', targetWorkspaceIds: ['proj-1'] }))
      .toMatchObject({ targetWorkspaceIds: ['proj-1'] })
    expect(createFinancialStatementSetSchema.parse({
      entityName: 'GMAS', fiscalYear: 2026, asOfDate: '2026-03-31', accountIds: ['acct-1'], personalWorkspaceIds: [],
    })).toMatchObject({ personalWorkspaceIds: [] })
    expect(splitLineInput.parse({ amount: '1.00', workspaceId: null })).toMatchObject({ workspaceId: null })
  })

  it('accepts identical canonical and legacy values, including null and equal arrays', () => {
    expect(createDebtSchema.parse({ creditor: 'Bank', kind: 'MORTGAGE', projectId: 'proj-1', workspaceId: 'proj-1' }))
      .toMatchObject({ workspaceId: 'proj-1' })
    expect(createDebtSchema.parse({ creditor: 'Bank', kind: 'MORTGAGE', projectId: null, workspaceId: null }))
      .toMatchObject({ workspaceId: null })
    expect(previewOverheadProrationSchema.parse({ closeId: 'c1', targetProjectIds: ['a'], targetWorkspaceIds: ['a'] }))
      .toMatchObject({ targetWorkspaceIds: ['a'] })
    expect(createFinancialStatementSetSchema.parse({
      entityName: 'GMAS', fiscalYear: 2026, asOfDate: '2026-03-31', accountIds: ['acct-1'],
      personalProjectIds: ['p1'], personalWorkspaceIds: ['p1'],
    })).toMatchObject({ personalWorkspaceIds: ['p1'] })
  })

  it('rejects conflicting canonical and legacy values, including null and array mismatches', () => {
    expect(createDebtSchema.safeParse({ creditor: 'Bank', kind: 'MORTGAGE', projectId: 'a', workspaceId: 'b' }).success).toBe(false)
    expect(createDebtSchema.safeParse({ creditor: 'Bank', kind: 'MORTGAGE', projectId: null, workspaceId: 'b' }).success).toBe(false)
    expect(createDebtSchema.safeParse({ creditor: 'Bank', kind: 'MORTGAGE', projectId: 'a', workspaceId: null }).success).toBe(false)
    expect(listMileageTripsSchema.safeParse({ projectId: 'a', workspaceId: 'b' }).success).toBe(false)
    expect(listFixedAssetsSchema.safeParse({ projectId: null, workspaceId: 'b' }).success).toBe(false)
    expect(previewOverheadProrationSchema.safeParse({
      closeId: 'c1', targetProjectIds: ['a', 'b'], targetWorkspaceIds: ['a'],
    }).success).toBe(false)
    expect(createFinancialStatementSetSchema.safeParse({
      entityName: 'GMAS', fiscalYear: 2026, asOfDate: '2026-03-31', accountIds: ['acct-1'],
      personalProjectIds: [], personalWorkspaceIds: ['p1'],
    }).success).toBe(false)
    expect(previewAllocationSchema.safeParse({
      closeId: 'close-1', transactionId: 'tx-1',
      lines: [{ amountCents: 100, treatment: 'expense', projectId: 'a', workspaceId: 'b' }],
    }).success).toBe(false)
    expect(setTransactionSplitsSchema.safeParse({
      transactionId: 'tx-1', expectedSplitRevision: 0, idempotencyKey: 'key-1',
      lines: [{ amount: '10.00', projectId: 'a', workspaceId: null }],
    }).success).toBe(false)
    expect(splitLineInput.safeParse({ amount: '1.00', projectId: 'a', workspaceId: 'b' }).success).toBe(false)
  })

  it('applies the legacy validation bounds to the canonical fields', () => {
    expect(createDebtSchema.safeParse({ creditor: 'Bank', kind: 'MORTGAGE', projectId: '' }).success).toBe(false)
    expect(previewOverheadProrationSchema.safeParse({ closeId: 'c1', targetProjectIds: [] }).success).toBe(false)
    expect(previewOverheadProrationSchema.safeParse({
      closeId: 'c1', targetProjectIds: Array.from({ length: 201 }, (_, i) => `p${i}`),
    }).success).toBe(false)
    expect(createFinancialStatementSetSchema.safeParse({
      entityName: 'GMAS', fiscalYear: 2026, asOfDate: '2026-03-31', accountIds: ['acct-1'],
      personalProjectIds: Array.from({ length: 201 }, (_, i) => `p${i}`),
    }).success).toBe(false)
    expect(createDebtSchema.safeParse({ creditor: 'Bank', kind: 'MORTGAGE', projectId: 'p1', bogus: 1 }).success).toBe(false)
  })

  it('exposes canonical and deprecated legacy fields in the input JSON Schema', () => {
    const debt = inputProperties(createDebtSchema, 'projectId', 'workspaceId')
    expect(debt.workspaceId.description).toMatch(/deprecat/i)

    const set = inputProperties(createFinancialStatementSetSchema, 'personalProjectIds', 'personalWorkspaceIds')
    expect(set.personalWorkspaceIds.description).toMatch(/deprecat/i)

    const proration = inputProperties(previewOverheadProrationSchema, 'targetProjectIds', 'targetWorkspaceIds')
    expect(proration.targetWorkspaceIds.description).toMatch(/deprecat/i)

    const allocation = inputProperties(previewAllocationSchema, 'projectId', 'workspaceId')
    expect(allocation.workspaceId.description).toMatch(/deprecat/i)

    const trip = inputProperties(createMileageTripSchema, 'projectId', 'workspaceId')
    expect(trip.workspaceId.description).toMatch(/deprecat/i)

    const asset = inputProperties(createFixedAssetSchema, 'projectId', 'workspaceId')
    expect(asset.workspaceId.description).toMatch(/deprecat/i)

    const splits = inputProperties(setTransactionSplitsSchema, 'projectId', 'workspaceId')
    expect(splits.workspaceId.description).toMatch(/deprecat/i)
  })
})
