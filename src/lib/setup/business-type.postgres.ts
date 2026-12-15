/**
 * Stage A M6 — one typed business type per user (T30). Disposable Postgres
 * suite run via `pnpm test:splits-postgres`.
 */
import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, describe, expect, it } from 'vitest'
import { PrismaClient } from '@/generated/prisma/client'
import { setupBusinessType, BusinessTypeConflictError } from '@/lib/setup/business-type'

const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.SPLITS_TEST_DATABASE_URL! }) })
const userId = () => `business-type-${randomUUID()}`

afterAll(async () => db.$disconnect())

describe('business-type setup on disposable Postgres (T30)', () => {
  it('reuses renamed and legacy destinations by role without reclassifying history', async () => {
    const user = userId()
    await db.userPreference.create({ data: { userId: user, businessType: 'property', data: {} } })
    await db.workspace.createMany({ data: [
      { userId: user, slug: 'business', name: 'Business', type: 'PROPERTY', accountingRole: 'UNATTRIBUTED', isDefault: true },
      { userId: user, slug: 'private', name: 'Family', type: 'PROPERTY', accountingRole: 'PERSONAL' },
      { userId: user, slug: 'shared', name: 'General costs', type: 'OTHER', accountingRole: 'SHARED_OVERHEAD' },
    ] })
    const legacy = await db.workspace.findFirstOrThrow({ where: { userId: user, slug: 'business' } })
    const bank = await db.institutionSchema.create({ data: { name: user, country: 'US', csvMapping: {} } })
    const account = await db.account.create({ data: { userId: user, institutionSchemaId: bank.id, type: 'CHECKING', name: 'Checking' } })
    const rule = await db.categorizationRule.create({ data: { userId: user, name: 'Original', categoryName: 'Fees', workspaceId: legacy.id, conditions: [] } })
    await db.transaction.createMany({ data: Array.from({ length: 2460 }, (_, i) => ({
      accountId: account.id, workspaceId: legacy.id, amount: -1, date: new Date('2025-01-01'),
      duplicateHash: `${user}-${i}`, description: 'Original', rawData: {},
    })) })
    await setupBusinessType(db, user, 'property', true)
    expect(await db.transaction.count({ where: { accountId: account.id, workspaceId: legacy.id } })).toBe(2460)
    expect(await db.categorizationRule.findUnique({ where: { id: rule.id } })).toEqual(rule)
    const projects = await db.workspace.findMany({ where: { userId: user } })
    expect(projects).toHaveLength(3)
    expect(projects.find(p => p.name === 'Business')?.accountingRole).toBe('UNATTRIBUTED')
  })

  it('replaces only missing active roles, preserving archived and multiple eligible destinations', async () => {
    const user = userId()
    await expect(setupBusinessType(db, user, 'property', true)).rejects.toThrow()
    await db.userPreference.create({ data: { userId: user, businessType: 'property' } })
    await db.workspace.createMany({ data: [
      { userId: user, slug: 'personal', name: 'Personal', type: 'OTHER', accountingRole: 'PERSONAL', isActive: false },
      ...['old', 'new'].map(slug => ({ userId: user, slug, name: slug, type: 'PROPERTY' as const, accountingRole: 'SHARED_OVERHEAD' as const })),
    ] })
    const result = await setupBusinessType(db, user, 'property', true)
    expect(result.overheadWorkspace).toBeNull()
    const rows = await db.workspace.findMany({ where: { userId: user } })
    expect(rows).toHaveLength(4)
    expect(rows.filter(p => p.accountingRole === 'PERSONAL' && p.isActive)).toHaveLength(1)
    expect(await db.categoryGroup.count({ where: { userId: user } })).toBe(0)
  })

  it('adds only missing roles under concurrent same-choice upgrades', async () => {
    const user = userId()
    await db.userPreference.create({ data: { userId: user, businessType: 'freelance', data: {} } })
    await db.workspace.create({ data: { userId: user, name: 'Personal', type: 'CLIENT', slug: 'personal' } })
    await Promise.all([setupBusinessType(db, user, 'freelance'), setupBusinessType(db, user, 'freelance')])
    const rows = await db.workspace.findMany({ where: { userId: user } })
    expect(rows.map(p => p.accountingRole).sort()).toEqual(['PERSONAL', 'SHARED_OVERHEAD', 'STANDARD'])
    expect(rows.find(p => p.slug === 'personal')?.accountingRole).toBe('STANDARD')
  })

  it('sets up all three choices with the right seeding and no duplicate overhead', async () => {
    const freelance = userId()
    const property = userId()
    const personal = userId()

    const f = await setupBusinessType(db, freelance, 'freelance')
    expect(f).toMatchObject({ businessType: 'freelance', redirectTo: '/setup/work-profile', resolvedWithoutSeeding: false })
    expect(f.overheadWorkspace).toMatchObject({ name: 'Business overhead' })
    expect(await db.categoryGroup.count({ where: { userId: freelance } })).toBeGreaterThan(0)
    const fOverhead = await db.workspace.findFirst({ where: { userId: freelance, isDefault: true } })
    expect(fOverhead).toMatchObject({ type: 'OTHER', accountingRole: 'SHARED_OVERHEAD' })

    const p = await setupBusinessType(db, property, 'property')
    expect(p).toMatchObject({ businessType: 'property', redirectTo: '/portfolio?onboarding=1' })
    expect(p.overheadWorkspace).not.toBeNull()
    expect(await db.categoryGroup.count({ where: { userId: property } })).toBeGreaterThan(0)

    const pe = await setupBusinessType(db, personal, 'personal')
    expect(pe).toMatchObject({ businessType: 'personal', redirectTo: '/bank-accounts?onboarding=1' })
    expect(pe.overheadWorkspace).toBeNull()
    expect(await db.workspace.count({ where: { userId: personal } })).toBe(0)
    const personalGroups = await db.categoryGroup.findMany({ where: { userId: personal }, select: { scheduleRef: true } })
    expect(personalGroups.length).toBeGreaterThan(0)
    expect(personalGroups.every(g => g.scheduleRef === 'none')).toBe(true)

    for (const [user, expected] of [[freelance, 'freelance'], [property, 'property'], [personal, 'personal']] as const) {
      const pref = await db.userPreference.findUniqueOrThrow({ where: { userId: user } })
      expect(pref.businessType).toBe(expected)
      expect((pref.data as Record<string, unknown>).businessType).toBeUndefined()
    }
  })

  it('retry of the same choice succeeds without seeding again', async () => {
    const user = userId()
    await setupBusinessType(db, user, 'property')
    const groups = await db.categoryGroup.count({ where: { userId: user } })
    const workspaces = await db.workspace.count({ where: { userId: user } })

    const retry = await setupBusinessType(db, user, 'property')
    expect(retry).toMatchObject({ businessType: 'property', resolvedWithoutSeeding: false })
    expect(retry.overheadWorkspace).toBeNull()
    expect(await db.categoryGroup.count({ where: { userId: user } })).toBe(groups)
    expect(await db.workspace.count({ where: { userId: user } })).toBe(workspaces)
  })

  it('concurrent different choices produce exactly one winner and a 409 conflict', async () => {
    const user = userId()
    const results = await Promise.allSettled([
      setupBusinessType(db, user, 'property'),
      setupBusinessType(db, user, 'freelance'),
    ])
    const fulfilled = results.filter(r => r.status === 'fulfilled')
    const rejected = results.filter(r => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(1)
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(BusinessTypeConflictError)
    expect(((rejected[0] as PromiseRejectedResult).reason as BusinessTypeConflictError).status).toBe(409)

    const winner = (fulfilled[0] as PromiseFulfilledResult<Awaited<ReturnType<typeof setupBusinessType>>>).value.businessType
    const pref = await db.userPreference.findUniqueOrThrow({ where: { userId: user } })
    expect(pref.businessType).toBe(winner)
    expect(await db.workspace.count({ where: { userId: user } })).toBe(2)
    const groups = await db.categoryGroup.findMany({ where: { userId: user }, select: { scheduleRef: true } })
    expect(groups.length).toBeGreaterThan(0)
    if (winner === 'property') expect(groups.some(g => g.scheduleRef?.includes('E'))).toBe(true)
  })

  it('resolves a legacy both owner without reseeding categories or moving history', async () => {
    const user = userId()
    const institution = await db.institutionSchema.create({ data: { name: `BT bank ${user}`, country: 'US', csvMapping: {} } })
    const account = await db.account.create({ data: { userId: user, institutionSchemaId: institution.id, name: 'Checking', type: 'CHECKING' } })
    const group = await db.categoryGroup.create({ data: { userId: user, name: 'Legacy group', taxType: 'expense' } })
    await db.category.create({ data: { userId: user, groupId: group.id, name: 'Legacy category' } })
    const project = await db.workspace.create({ data: { userId: user, name: 'Legacy client', slug: `legacy-${user}`, type: 'CLIENT' } })
    await db.transaction.create({
      data: {
        accountId: account.id, workspaceId: project.id, date: new Date('2025-01-05T00:00:00Z'),
        amount: '10.00', description: 'Legacy row', duplicateHash: `dup-${user}`, rawData: {},
      },
    })
    await db.userPreference.create({
      data: { userId: user, businessType: null, data: { businessType: 'both', displayName: 'Legacy Owner' } },
    })

    const result = await setupBusinessType(db, user, 'property')
    expect(result).toMatchObject({ businessType: 'property', resolvedWithoutSeeding: true })

    const pref = await db.userPreference.findUniqueOrThrow({ where: { userId: user } })
    expect(pref.businessType).toBe('property')
    expect(pref.data).toEqual({ displayName: 'Legacy Owner', onboardingStep: 'accounts' })

    // History preserved: single legacy category group, project and transaction intact.
    expect(await db.categoryGroup.findMany({ where: { userId: user }, select: { name: true } })).toEqual([{ name: 'Legacy group' }])
    expect(await db.category.count({ where: { userId: user } })).toBe(1)
    expect(await db.workspace.findUniqueOrThrow({ where: { id: project.id } })).toMatchObject({ name: 'Legacy client', type: 'CLIENT' })
    expect(await db.transaction.count({ where: { account: { userId: user } } })).toBe(1)
  })
})
