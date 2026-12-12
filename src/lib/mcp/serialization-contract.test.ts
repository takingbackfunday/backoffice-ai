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
const accountRow = (lastImportAt: Date | null) => ({
  id: 'acc-1', name: 'Checking', type: 'CHECKING' as const, currency: 'USD',
  institutionSchemaId: 'inst', lastImportAt,
})

describe('MCP serialization contract', () => {
  it('serializeAccount converts a Date lastImportAt to an ISO string and keeps null', () => {
    expect(serializeAccount(accountRow(importedAt))).toEqual({
      ...accountRow(null), lastImportAt: '2026-04-25T13:01:39.039Z',
    })
    expect(serializeAccount(accountRow(null)).lastImportAt).toBeNull()
    expect(findDatePaths(serializeAccount(accountRow(importedAt)))).toEqual([])
  })

  it('the raw Prisma row is exactly what the account output schemas reject', () => {
    // Pins the original list_accounts bug: Date where the schema expects a string.
    expect(toolOutputs.list_accounts.safeParse({ items: [accountRow(importedAt)], nextPage: null }).success).toBe(false)
    expect(toolOutputs.create_account?.safeParse(accountRow(importedAt)).success).toBe(false)
    expect(toolOutputs.update_account?.safeParse(accountRow(importedAt)).success).toBe(false)
    // Null passed every old mock, which is why the bug shipped.
    expect(toolOutputs.list_accounts.safeParse({ items: [accountRow(null)], nextPage: null }).success).toBe(true)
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

  it('serializeTransaction emits a YYYY-MM-DD day and no raw Dates', () => {
    const serialized = serializeTransaction('user-1', {
      id: 'tx-1', date: new Date('2026-11-26T00:00:00.000Z'), amount: money('-2.10'),
      description: 'Coffee shop', categoryId: null, category: null, accountId: 'acc-1',
      payeeId: null, notes: null, tags: [], account: { currency: 'EUR' }, workspace: null,
    })
    expect(serialized.date).toBe('2026-11-26')
    expect(findDatePaths(serialized)).toEqual([])
    expect(findDatePaths(replaceDatesWithIsoStrings(serialized))).toEqual([])
  })
})
