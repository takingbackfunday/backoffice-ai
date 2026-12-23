import { describe, expect, it } from 'vitest'
import { money } from '@/lib/money'
import {
  replaceDatesWithIsoStrings, serializeAccount, serializeTransaction,
} from './finance-data'
import { toolOutputs } from './output-schemas'

/** Paths of any raw Date instances anywhere inside a value. */
function findDatePaths(value: unknown, path = '$'): string[] {
  if (value instanceof Date) return [path]
  if (Array.isArray(value)) return value.flatMap((entry, i) => findDatePaths(entry, `${path}[${i}]`))
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, entry]) => findDatePaths(entry, `${path}.${key}`))
  }
  return []
}

const importedAt = new Date('2026-04-25T13:01:39.039Z')
const archivedAt = new Date('2026-05-01T13:01:39.039Z')
const updatedAt = new Date('2026-05-02T13:01:39.039Z')
const accountRow = (lastImportAt: Date | null, archived: Date | null = null) => ({
  id: 'acc-1', name: 'Checking', type: 'CHECKING' as const, currency: 'USD',
  institutionSchemaId: 'inst', lastImportAt, archivedAt: archived, updatedAt,
})
const serializedAccount = (lastImportAt: string | null, isActive: boolean) => ({
  id: 'acc-1', name: 'Checking', type: 'CHECKING', currency: 'USD',
  institutionSchemaId: 'inst', lastImportAt, isActive,
})

describe('MCP serialization contract', () => {
  it('serializeAccount converts a Date lastImportAt to an ISO string and keeps null', () => {
    expect(serializeAccount(accountRow(importedAt))).toEqual(serializedAccount('2026-04-25T13:01:39.039Z', true))
    expect(serializeAccount(accountRow(null)).lastImportAt).toBeNull()
    expect(findDatePaths(serializeAccount(accountRow(importedAt)))).toEqual([])
  })

  it('serializeAccount derives isActive from archivedAt and exposes neither lifecycle field', () => {
    const archived = serializeAccount(accountRow(importedAt, archivedAt))
    expect(archived).toEqual(serializedAccount('2026-04-25T13:01:39.039Z', false))
    expect(archived).not.toHaveProperty('archivedAt')
    expect(archived).not.toHaveProperty('updatedAt')
    expect(findDatePaths(archived)).toEqual([])
  })

  it('the raw Prisma row is exactly what the account output schemas reject', () => {
    // Pins the original list_accounts bug: Date where the schema expects a
    // string, plus lifecycle fields (archivedAt/updatedAt) and no isActive.
    expect(toolOutputs.list_accounts.safeParse({ items: [accountRow(importedAt)], nextPage: null }).success).toBe(false)
    expect(toolOutputs.create_account?.safeParse(accountRow(importedAt)).success).toBe(false)
    expect(toolOutputs.update_account?.safeParse(accountRow(importedAt)).success).toBe(false)
    // A null lastImportAt used to pass every old mock; the raw row still
    // fails now because isActive is required and must be derived.
    expect(toolOutputs.list_accounts.safeParse({ items: [accountRow(null)], nextPage: null }).success).toBe(false)
    expect(toolOutputs.create_account?.safeParse(accountRow(null)).success).toBe(false)
    expect(toolOutputs.update_account?.safeParse(accountRow(null)).success).toBe(false)
  })

  it('a mixed active/archived page serializes and validates for all three account outputs', () => {
    const items = [serializeAccount(accountRow(importedAt)), serializeAccount(accountRow(null, archivedAt))]
    expect(items.map(item => item.isActive)).toEqual([true, false])
    expect(toolOutputs.list_accounts.parse({ items, nextPage: null })).toEqual({ items, nextPage: null })
    for (const item of items) {
      expect(toolOutputs.create_account?.parse(item)).toEqual(item)
      expect(toolOutputs.update_account?.parse(item)).toEqual(item)
    }
  })

  it('serialized accounts validate against every account output schema', () => {
    const serialized = serializeAccount(accountRow(importedAt))
    expect(toolOutputs.list_accounts.parse({ items: [serialized], nextPage: null })).toEqual({
      items: [serialized], nextPage: null,
    })
    expect(toolOutputs.create_account?.parse(serialized)).toEqual(serialized)
    expect(toolOutputs.update_account?.parse(serialized)).toEqual(serialized)
    const nullPage = toolOutputs.list_accounts.parse({
      items: [serializeAccount(accountRow(null))], nextPage: null,
    }) as { items: { lastImportAt: string | null }[] }
    expect(nullPage.items[0].lastImportAt).toBeNull()
  })

  it('replaceDatesWithIsoStrings leaves no raw Date at any depth but preserves non-plain objects', () => {
    const amount = money('12.34')
    const guarded = replaceDatesWithIsoStrings({
      when: importedAt,
      nested: { list: [importedAt, { deep: importedAt }] },
      amount,
      plain: { count: 3 },
    }) as { when: unknown; nested: unknown; amount: unknown; plain: unknown }
    expect(findDatePaths(guarded)).toEqual([])
    expect(guarded.when).toBe('2026-04-25T13:01:39.039Z')
    // Decimal instances must survive for JSON serialization downstream.
    expect(guarded.amount).toBe(amount)
    expect(guarded.plain).toEqual({ count: 3 })
  })

  it('serialized fixed-asset and mileage records validate against their output schemas', () => {
    // Service serializers already emit day strings + integer cents (no Dates);
    // pin that contract so a future raw-Date row fails here, R0-style.
    const asset = {
      id: 'fa-1', workspaceId: 'prop', name: 'Boiler', assetClass: 'RENTAL_PERSONAL_PROPERTY',
      method: 'DB200', convention: 'HALF_YEAR', recoveryMonths: 60, currency: 'USD',
      placedInServiceDate: '2025-01-15', costBasisCents: 100_000, section179Cents: 0, bonusPct: 0,
      electionSource: null, priorAccumulatedDepreciationCents: 0, priorAsOfDate: null,
      disposedDate: null, saleProceedsCents: null, provenance: 'APP', evidence: null,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', depreciationEntryCount: 0,
    }
    expect(toolOutputs.list_fixed_assets.safeParse({ items: [asset], nextPage: null }).success).toBe(true)
    expect(toolOutputs.create_fixed_asset?.safeParse(asset).success).toBe(true)
    expect(toolOutputs.list_fixed_assets.safeParse({
      items: [{ ...asset, placedInServiceDate: new Date('2025-01-15T00:00:00Z') }], nextPage: null,
    }).success).toBe(false)

    const trip = {
      id: 'trip-1', workspaceId: 'prop', date: '2025-06-15', origin: 'Office', destination: 'Property',
      purpose: 'Inspection', miles: '10.00', milesHundredths: 1000, roundTrip: false, vehicleLabel: 'Truck',
      recordedAs: 'CONTEMPORANEOUS', provenance: 'APP', notes: null,
      createdAt: '2025-06-15T12:00:00.000Z', updatedAt: '2025-06-15T12:00:00.000Z',
    }
    expect(toolOutputs.list_mileage_trips.safeParse({ items: [trip], nextPage: null }).success).toBe(true)
    expect(toolOutputs.create_mileage_trip?.safeParse(trip).success).toBe(true)
    expect(toolOutputs.summarize_mileage?.safeParse({
      totalCents: 700, tripCount: 1,
      periods: [{ workspaceId: 'prop', rateFrom: '2025-01-01', rateTo: '2025-12-31', rateTenthCents: 700, effectiveMilesHundredths: 1000, deductionCents: 700, tripCount: 1 }],
    }).success).toBe(true)
  })

  it('serializeTransaction emits a YYYY-MM-DD day and no raw Dates', () => {
    const serialized = serializeTransaction('user-1', {
      id: 'tx-1', date: new Date('2026-11-26T00:00:00.000Z'), amount: money('-2.10'),
      description: 'Coffee shop', categoryId: null, category: null, accountId: 'acc-1',
      payeeId: null, notes: null, tags: [], account: { currency: 'EUR' }, project: null,
    })
    expect(serialized.date).toBe('2026-11-26')
    expect(findDatePaths(serialized)).toEqual([])
    expect(findDatePaths(replaceDatesWithIsoStrings(serialized))).toEqual([])
  })
})
