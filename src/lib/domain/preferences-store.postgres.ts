import { randomUUID } from 'node:crypto'
import { afterAll, expect, it, vi } from 'vitest'
import { patchUserPreferences, setDefaultPreferenceIfMissing } from '@/lib/preferences-store'
import { db } from './postgres-fixture'

vi.mock('@/lib/prisma', async () => ({ prisma: (await import('./postgres-fixture')).db }))

afterAll(() => db.$disconnect())

it('preserves both concurrent patches when the first insert races', async () => {
  const userId = randomUUID()
  expect(await db.userPreference.findUnique({ where: { userId } })).toBeNull()

  await Promise.all([
    patchUserPreferences(userId, { quoteTerms: 'Net 15' }, db),
    patchUserPreferences(userId, { dashboardCurrency: 'EUR' }, db),
  ])

  const row = await db.userPreference.findUniqueOrThrow({ where: { userId } })
  expect(row.data).toEqual({ quoteTerms: 'Net 15', dashboardCurrency: 'EUR' })
})

it('preserves both concurrent patches to an existing row', async () => {
  const userId = randomUUID()
  await db.userPreference.create({ data: {
    userId,
    businessType: 'property',
    data: { quoteTerms: 'Net 7', dashboardCurrency: 'USD', businessName: 'Acme' },
  } })

  await Promise.all([
    patchUserPreferences(userId, { quoteTerms: 'Net 15' }, db),
    patchUserPreferences(userId, { dashboardCurrency: 'EUR' }, db),
  ])

  const row = await db.userPreference.findUniqueOrThrow({ where: { userId } })
  expect(row.data).toEqual({ quoteTerms: 'Net 15', dashboardCurrency: 'EUR', businessName: 'Acme' })
  expect(row.businessType).toBe('property')
})

it('preserves a concurrent default and patch', async () => {
  const userId = randomUUID()
  await db.userPreference.create({ data: {
    userId,
    businessType: 'freelance',
    data: { businessName: 'Acme' },
  } })

  const [currency] = await Promise.all([
    setDefaultPreferenceIfMissing(userId, 'dashboardCurrency', 'USD', db),
    patchUserPreferences(userId, { quoteTerms: 'Net 30' }, db),
  ])

  expect(currency).toBe('USD')
  const row = await db.userPreference.findUniqueOrThrow({ where: { userId } })
  expect(row.data).toEqual({ businessName: 'Acme', dashboardCurrency: 'USD', quoteTerms: 'Net 30' })
})

it('returns an existing default without overwriting it', async () => {
  const userId = randomUUID()
  await db.userPreference.create({ data: {
    userId,
    data: { dashboardCurrency: 'GBP', quoteTerms: 'Net 30' },
  } })

  await expect(setDefaultPreferenceIfMissing(userId, 'dashboardCurrency', 'USD', db)).resolves.toBe('GBP')
  const row = await db.userPreference.findUniqueOrThrow({ where: { userId } })
  expect(row.data).toEqual({ dashboardCurrency: 'GBP', quoteTerms: 'Net 30' })
})

it('clears a null top-level key while preserving siblings and businessType', async () => {
  const userId = randomUUID()
  await db.userPreference.create({ data: {
    userId,
    businessType: 'freelance',
    data: { quoteTerms: 'Net 15', dashboardCurrency: 'EUR', businessName: 'Acme' },
  } })

  const result = await patchUserPreferences(userId, { quoteTerms: null }, db)

  expect(result).toEqual({
    data: { dashboardCurrency: 'EUR', businessName: 'Acme' },
    businessType: 'freelance',
  })
  const row = await db.userPreference.findUniqueOrThrow({ where: { userId } })
  expect(row.data).toEqual({ dashboardCurrency: 'EUR', businessName: 'Acme' })
  expect(row.data).not.toHaveProperty('quoteTerms')
  expect(row.businessType).toBe('freelance')
})
