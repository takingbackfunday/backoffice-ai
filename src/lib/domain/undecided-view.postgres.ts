import { randomUUID } from 'node:crypto'
import { afterAll, expect, it } from 'vitest'
import { db, owner } from './postgres-fixture'
import { getUndecidedBusinessView } from './undecided-view'

afterAll(() => db.$disconnect())

it('reports Undecided $ for business owners with unassigned or legacy Unattributed rows', async () => {
  const { userId, base, scope } = await owner('property')
  expect(await getUndecidedBusinessView(db, userId)).toBeNull()

  const legacy = await db.workspace.create({ data: { userId, name: 'Business', type: 'OTHER', slug: 'business', accountingRole: 'UNATTRIBUTED' } })
  const unassigned = await db.transaction.create({ data: { ...base, accountId: scope.accountIds[0], amount: -75,
    date: new Date('2026-12-02'), duplicateHash: randomUUID(), rawData: {} } })
  await db.transaction.create({ data: { ...base, accountId: scope.accountIds[0], amount: -25, workspaceId: legacy.id,
    date: new Date('2026-12-03'), duplicateHash: randomUUID(), rawData: {} } })

  const view = await getUndecidedBusinessView(db, userId)
  expect(view).toMatchObject({ truncated: false })
  expect(view!.totals[0]).toMatchObject({ currency: 'USD', outflow: '100.00', assignedOutflow: '0.00',
    undecidedOutflow: '100.00', undecidedLines: 2 })

  // Assigning every undecided row retires the notice.
  const client = await db.workspace.create({ data: { userId, name: 'Oak', type: 'PROPERTY', slug: 'oak' } })
  await db.transaction.updateMany({ where: { accountId: scope.accountIds[0] }, data: { workspaceId: client.id } })
  expect(await getUndecidedBusinessView(db, userId)).toBeNull()
  expect(unassigned.id).toBeTruthy()
})

it('never shows the Undecided business notice to personal or null business-mode owners', async () => {
  const personal = await owner('personal')
  await db.transaction.create({ data: { ...personal.base, accountId: personal.scope.accountIds[0], amount: -12,
    date: new Date('2026-12-02'), duplicateHash: randomUUID(), rawData: {} } })
  expect(await getUndecidedBusinessView(db, personal.userId)).toBeNull()

  const unset = await owner('property')
  await db.userPreference.update({ where: { userId: unset.userId }, data: { businessType: null } })
  await db.transaction.create({ data: { ...unset.base, accountId: unset.scope.accountIds[0], amount: -14,
    date: new Date('2026-12-02'), duplicateHash: randomUUID(), rawData: {} } })
  expect(await getUndecidedBusinessView(db, unset.userId)).toBeNull()
})
