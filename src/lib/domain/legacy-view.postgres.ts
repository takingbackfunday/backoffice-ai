import { randomUUID } from 'node:crypto'
import { afterAll, expect, it } from 'vitest'
import { db, owner } from './postgres-fixture'
import { acknowledgeLegacyView, getBusinessView, getLegacyView } from './legacy-view'

afterAll(() => db.$disconnect())

it('activates the temporary dual view only for legacy business owners with undecided rows, then retires it', async () => {
  const { userId, base, scope } = await owner('property')

  expect(await getLegacyView(db, userId)).toMatchObject({ legacy: false, active: false })
  await db.userPreference.update({ where: { userId }, data: { legacyDualView: true } })
  expect(await getLegacyView(db, userId)).toMatchObject({ legacy: true, active: false })

  await db.transaction.create({ data: { ...base, accountId: scope.accountIds[0], amount: -75,
    date: new Date('2026-12-02'), duplicateHash: randomUUID(), rawData: {} } })
  const active = await getLegacyView(db, userId)
  expect(active).toMatchObject({ legacy: true, active: true, acknowledgedAt: null })
  expect(active.totals[0]).toMatchObject({ currency: 'USD', outflow: '75.00', assignedOutflow: '0.00',
    undecidedOutflow: '75.00', undecidedLines: 1 })

  const acknowledged = await acknowledgeLegacyView(db, userId)
  expect(acknowledged).toMatchObject({ legacy: true, active: false })
  expect(acknowledged.acknowledgedAt).toEqual(expect.any(String))

  // A fresh legacy owner auto-retires when all undecided rows are assigned.
  const second = await owner('freelance')
  const secondClient = await db.workspace.create({ data: { userId: second.userId, name: 'Acme', type: 'CLIENT', slug: 'acme' } })
  await db.userPreference.update({ where: { userId: second.userId }, data: { legacyDualView: true } })
  const row = await db.transaction.create({ data: { ...second.base, accountId: second.scope.accountIds[0], amount: -40,
    date: new Date('2026-12-02'), duplicateHash: randomUUID(), rawData: {} } })
  expect(await getLegacyView(db, second.userId)).toMatchObject({ active: true })
  await db.transaction.update({ where: { id: row.id }, data: { workspaceId: secondClient.id } })
  expect(await getLegacyView(db, second.userId)).toMatchObject({ legacy: true, active: false })
  // Personal-mode owners never get a dual view.
  const personal = await owner('personal')
  await db.userPreference.update({ where: { userId: personal.userId }, data: { legacyDualView: true } })
  await db.transaction.create({ data: { ...personal.base, accountId: personal.scope.accountIds[0], amount: -12,
    date: new Date('2026-12-02'), duplicateHash: randomUUID(), rawData: {} } })
  expect(await getLegacyView(db, personal.userId)).toMatchObject({ legacy: false, active: false })
  expect(await getBusinessView(db, personal.userId)).toBeNull()
  // Non-legacy owners never get a dual view or acknowledgement.
  await expect(acknowledgeLegacyView(db, personal.userId)).rejects.toMatchObject({ status: 404 })

  // D: new business owners without the legacy marker still see Undecided $.
  const fresh = await owner('property')
  await db.transaction.create({ data: { ...fresh.base, accountId: fresh.scope.accountIds[0], amount: -18,
    date: new Date('2026-12-02'), duplicateHash: randomUUID(), rawData: {} } })
  const generic = await getBusinessView(db, fresh.userId)
  expect(generic).toMatchObject({ legacy: false, active: true })
  expect(generic!.totals[0]).toMatchObject({ undecidedOutflow: '18.00', undecidedLines: 1 })
  expect(await getBusinessView(db, fresh.userId)).toMatchObject({ legacy: false, active: true })
  // After acknowledgement a legacy owner falls back to the generic Undecided notice for remaining debt.
  expect(await getBusinessView(db, userId)).toMatchObject({ legacy: false, active: true })
})
