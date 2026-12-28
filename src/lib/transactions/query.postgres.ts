/**
 * R1a same-line filtering & line-level totals — disposable Postgres suite.
 *
 * Only included by `vitest.splits-postgres.config.ts` (loopback `_test` URL).
 * Executes the real Prisma predicates/aggregates from `query.ts` against the
 * SDD §6 fixture (EUR unless noted): T1 unsplit −100 (X∈GX, A) · T2 split
 * −30 (X, A)/−70 (Y∈GY, B), parent cleared · T3 split −20 (X, B)/−30 (Y, A) ·
 * T4 split −10 (X, B)/−50 (Y, A) · T5 unsplit +200 USD archived (Y, B) ·
 * T6 split −40 GBP (X, A)/−5 GBP (Y, B) · T7 unsplit −5 (Z∈GX, B) ·
 * T8 unsplit −15 (X, project null) · T9 split −15 (X, null)/−10 (Y, A) ·
 * T10 unsplit −15 (X, owned UNATTRIBUTED) · T11 split with stale parent
 * (X, A) but two −5 lines (Y, B) · T12 split −10/−10 both (X, B).
 * Foreign fixtures are added per-case. Split fixtures are created inside one
 * $transaction so the deferred split-sum guard (when installed by the splits
 * suite) validates the final state at commit.
 */
import { randomUUID } from 'node:crypto'
import { PrismaPg } from '@prisma/adapter-pg'
import { afterAll, beforeEach, expect, it } from 'vitest'
import { PrismaClient } from '@/generated/prisma/client'
import { safeReturnTo } from '@/lib/safe-return-to'
import {
  buildTransactionWhere,
  buildTransactionWhereParts,
  computeMatchedSplitAmount,
  loadLineTotalsByCurrency,
  loadTotalsByCurrency,
  type CurrencyTotal,
  type TransactionFilters,
} from './query'

const db = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.SPLITS_TEST_DATABASE_URL! }),
})

const day = (n: number) => new Date(`2026-01-${String(n).padStart(2, '0')}T00:00:00.000Z`)

type SplitLineInput = {
  amount: string
  categoryId?: string | null
  projectId?: string | null
  userId?: string
}

async function seed() {
  const token = randomUUID()
  const userId = `r1a-${token}`
  const foreign = `r1a-foreign-${token}`
  const institution = await db.institutionSchema.create({
    data: { name: `R1A bank ${token}`, country: 'US', csvMapping: {} },
  })
  const account = (currency: string, owner = userId, archived = false) => db.account.create({
    data: {
      userId: owner, institutionSchemaId: institution.id, name: `Acct ${currency} ${token}`,
      type: 'CHECKING', currency, ...(archived ? { archivedAt: new Date() } : {}),
    },
  })
  const eur = await account('EUR')
  const gbp = await account('gbp')
  const usd = await account('USD', userId, true)
  const foreignAccount = await account('EUR', foreign)

  const project = (name: string, owner = userId, accountingRole?: 'UNATTRIBUTED') => db.project.create({
    data: {
      userId: owner, name, slug: `${name.toLowerCase()}-${token}`, type: 'OTHER',
      ...(accountingRole ? { accountingRole } : {}),
    },
  })
  const projA = await project('A')
  const projB = await project('B')
  const unattributed = await project('None', userId, 'UNATTRIBUTED')
  const foreignProject = await project('Foreign', foreign)
  const foreignUnattributed = await project('ForeignNone', foreign, 'UNATTRIBUTED')

  const group = (name: string, owner = userId) => db.categoryGroup.create({ data: { userId: owner, name } })
  const gx = await group('GX')
  const gy = await group('GY')
  const foreignGroup = await group('ForeignGroup', foreign)
  const category = (name: string, groupId: string, owner = userId) =>
    db.category.create({ data: { userId: owner, groupId, name } })
  const catX = await category('X', gx.id)
  const catY = await category('Y', gy.id)
  const catZ = await category('Z', gx.id)
  const foreignCategory = await category('ForeignCat', foreignGroup.id, foreign)

  const addUnsplit = (
    label: string, dayNum: number, accountId: string, amount: string,
    categoryId: string | null, projectId: string | null,
  ) => db.transaction.create({
    data: {
      accountId, date: day(dayNum), amount, description: `R1A ${label}`,
      categoryId, projectId, duplicateHash: `r1a-${token}-${label}-${randomUUID()}`, rawData: {},
    },
  })

  const addSplit = async (
    label: string, dayNum: number, accountId: string, amount: string,
    parent: { categoryId?: string | null; projectId?: string | null },
    lines: SplitLineInput[],
  ) => db.$transaction(async (tx) => {
    const parentTx = await tx.transaction.create({
      data: {
        accountId, date: day(dayNum), amount, description: `R1A ${label}`,
        categoryId: parent.categoryId ?? null, projectId: parent.projectId ?? null,
        duplicateHash: `r1a-${token}-${label}-${randomUUID()}`, rawData: {},
      },
    })
    const splits = []
    for (const [i, line] of lines.entries()) {
      splits.push(await tx.transactionSplit.create({
        data: {
          transactionId: parentTx.id, userId: line.userId ?? userId, sortOrder: i,
          amount: line.amount, categoryId: line.categoryId ?? null, projectId: line.projectId ?? null,
        },
      }))
    }
    return { tx: parentTx, splits }
  })

  const t1 = await addUnsplit('T1', 1, eur.id, '-100.00', catX.id, projA.id)
  const t2 = await addSplit('T2', 2, eur.id, '-100.00', {}, [
    { amount: '-30.00', categoryId: catX.id, projectId: projA.id },
    { amount: '-70.00', categoryId: catY.id, projectId: projB.id },
  ])
  const t3 = await addSplit('T3', 3, eur.id, '-50.00', {}, [
    { amount: '-20.00', categoryId: catX.id, projectId: projB.id },
    { amount: '-30.00', categoryId: catY.id, projectId: projA.id },
  ])
  const t4 = await addSplit('T4', 4, eur.id, '-60.00', {}, [
    { amount: '-10.00', categoryId: catX.id, projectId: projB.id },
    { amount: '-50.00', categoryId: catY.id, projectId: projA.id },
  ])
  const t5 = await addUnsplit('T5', 5, usd.id, '200.00', catY.id, projB.id)
  const t6 = await addSplit('T6', 6, gbp.id, '-45.00', {}, [
    { amount: '-40.00', categoryId: catX.id, projectId: projA.id },
    { amount: '-5.00', categoryId: catY.id, projectId: projB.id },
  ])
  const t7 = await addUnsplit('T7', 7, eur.id, '-5.00', catZ.id, projB.id)
  const t8 = await addUnsplit('T8', 8, eur.id, '-15.00', catX.id, null)
  const t9 = await addSplit('T9', 9, eur.id, '-25.00', {}, [
    { amount: '-15.00', categoryId: catX.id, projectId: null },
    { amount: '-10.00', categoryId: catY.id, projectId: projA.id },
  ])
  const t10 = await addUnsplit('T10', 10, eur.id, '-15.00', catX.id, unattributed.id)
  const t11 = await addSplit('T11', 11, eur.id, '-10.00', { categoryId: catX.id, projectId: projA.id }, [
    { amount: '-5.00', categoryId: catY.id, projectId: projB.id },
    { amount: '-5.00', categoryId: catY.id, projectId: projB.id },
  ])
  const t12 = await addSplit('T12', 12, eur.id, '-20.00', {}, [
    { amount: '-10.00', categoryId: catX.id, projectId: projB.id },
    { amount: '-10.00', categoryId: catX.id, projectId: projB.id },
  ])
  await addUnsplit('TF1', 1, foreignAccount.id, '-999.00', foreignCategory.id, foreignProject.id)

  return {
    token, userId, foreign, eur, gbp, usd, projA, projB, unattributed,
    foreignProject, foreignUnattributed, gx, gy, foreignGroup,
    catX, catY, catZ, foreignCategory,
    t2FirstSplitId: t2.splits[0].id, t12Id: t12.tx.id,
    ids: {
      T1: t1.id, T2: t2.tx.id, T3: t3.tx.id, T4: t4.tx.id, T5: t5.id, T6: t6.tx.id,
      T7: t7.id, T8: t8.id, T9: t9.tx.id, T10: t10.id, T11: t11.tx.id, T12: t12.tx.id,
    },
    addUnsplit, addSplit,
  }
}

let f: Awaited<ReturnType<typeof seed>>
beforeEach(async () => {
  f = await seed()
})
afterAll(() => db.$disconnect())

const labelOf = (description: string) => description.replace(/^R1A\s+/, '')
const byLabelNumber = (a: string, b: string) => Number(a.slice(1)) - Number(b.slice(1))

interface RunResult {
  total: number
  ids: string[]
  labels: string[]
  totals: CurrencyTotal[] | undefined
  matched: Record<string, string | undefined>
}

/** Count + page + totals in one RepeatableRead snapshot, as the API does. */
async function runList(
  filters: TransactionFilters,
  opts: { skip?: number; take?: number } = {},
): Promise<RunResult> {
  const built = buildTransactionWhereParts(f.userId, filters)
  if (!built.ok) throw new Error(built.error)
  const parts = built.parts
  return db.$transaction(async (tx) => {
    const total = await tx.transaction.count({ where: parts.fullWhere })
    const rows = await tx.transaction.findMany({
      where: parts.fullWhere,
      include: {
        splits: {
          include: { project: true, category: { select: { id: true, userId: true, groupId: true } } },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        },
      },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      skip: opts.skip ?? 0,
      take: opts.take ?? 200,
    })
    const totals = parts.linePredicates
      ? await loadLineTotalsByCurrency(tx, f.userId, parts)
      : await loadTotalsByCurrency(tx, f.userId, parts.fullWhere)
    const matched: Record<string, string | undefined> = {}
    for (const row of rows) {
      matched[labelOf(row.description)] =
        parts.linePredicates && row.splits.length > 0
          ? computeMatchedSplitAmount(f.userId, row.splits, parts.linePredicates)
          : undefined
    }
    return {
      total,
      ids: rows.map((row) => row.id),
      labels: rows.map((row) => labelOf(row.description)).sort(byLabelNumber),
      totals,
      matched,
    }
  }, { isolationLevel: 'RepeatableRead' })
}

it('case 1: categoryId=X matches unsplit parents and matching split lines', async () => {
  const r = await runList({ categoryId: f.catX.id })
  expect(r.labels).toEqual(['T1', 'T2', 'T3', 'T4', 'T6', 'T8', 'T9', 'T10', 'T12'])
  expect(r.total).toBe(9)
  expect(r.totals).toEqual([
    { currency: 'EUR', netActivity: '-225.00', entryCount: 8, lineCount: 9 },
    { currency: 'GBP', netActivity: '-40.00', entryCount: 1, lineCount: 1 },
  ])
  expect(r.matched.T2).toBe('-30.00')
  expect(r.matched.T12).toBe('-20.00')
})

it('case 2: projectId=A matches parent or any A split line', async () => {
  const r = await runList({ projectId: f.projA.id })
  expect(r.labels).toEqual(['T1', 'T2', 'T3', 'T4', 'T6', 'T9'])
  expect(r.totals).toEqual([
    { currency: 'EUR', netActivity: '-220.00', entryCount: 5, lineCount: 5 },
    { currency: 'GBP', netActivity: '-40.00', entryCount: 1, lineCount: 1 },
  ])
})

it('case 3: categoryId=X + projectId=A must hold on ONE line (cross-line trap)', async () => {
  const r = await runList({ categoryId: f.catX.id, projectId: f.projA.id })
  expect(r.labels).toEqual(['T1', 'T2', 'T6'])
  expect(r.totals).toEqual([
    { currency: 'EUR', netActivity: '-130.00', entryCount: 2, lineCount: 2 },
    { currency: 'GBP', netActivity: '-40.00', entryCount: 1, lineCount: 1 },
  ])
  expect(r.matched.T2).toBe('-30.00')
})

it('case 4: categoryGroupId=GX also matches the Z line (group ≠ category)', async () => {
  const r = await runList({ categoryGroupId: f.gx.id })
  expect(r.labels).toEqual(['T1', 'T2', 'T3', 'T4', 'T6', 'T7', 'T8', 'T9', 'T10', 'T12'])
  expect(r.totals).toEqual([
    { currency: 'EUR', netActivity: '-230.00', entryCount: 9, lineCount: 10 },
    { currency: 'GBP', netActivity: '-40.00', entryCount: 1, lineCount: 1 },
  ])
})

it('case 5: categoryId=X + categoryGroupId=GY (X∉GY) matches nothing, totals [] present', async () => {
  const r = await runList({ categoryId: f.catX.id, categoryGroupId: f.gy.id })
  expect(r.labels).toEqual([])
  expect(r.total).toBe(0)
  expect(r.totals).toEqual([])
})

it('case 6: unassigned + categoryId=X counts null and owned UNATTRIBUTED lines only', async () => {
  await f.addUnsplit('T13', 13, f.eur.id, '-7.00', f.catX.id, f.foreignUnattributed.id)
  const r = await runList({ projectId: 'unassigned', categoryId: f.catX.id })
  expect(r.labels).toEqual(['T8', 'T9', 'T10'])
  expect(r.totals).toEqual([{ currency: 'EUR', netActivity: '-45.00', entryCount: 3, lineCount: 3 }])
  expect(r.matched.T9).toBe('-15.00')
})

it('case 7: foreign ids and foreign-owned split lines never match; blank currency voids totals', async () => {
  await f.addSplit('T13', 13, f.eur.id, '-100.00', {}, [
    { amount: '-60.00', categoryId: f.catX.id, projectId: f.projA.id, userId: f.foreign },
    { amount: '-40.00', categoryId: f.catY.id, projectId: f.projB.id },
  ])
  await f.addUnsplit('T14', 14, f.eur.id, '-33.00', f.foreignCategory.id, f.foreignProject.id)

  for (const filters of [
    { categoryId: f.foreignCategory.id },
    { projectId: f.foreignProject.id },
    { categoryGroupId: f.foreignGroup.id },
  ] satisfies TransactionFilters[]) {
    const r = await runList(filters)
    expect(r.labels).toEqual([])
    expect(r.totals).toEqual([])
  }

  const sameLine = await runList({ categoryId: f.catX.id, projectId: f.projA.id })
  expect(sameLine.labels).toEqual(['T1', 'T2', 'T6'])

  const blank = await db.account.create({
    data: {
      userId: f.userId, institutionSchemaId: f.eur.institutionSchemaId, name: 'Blank',
      type: 'CHECKING', currency: '   ',
    },
  })
  await f.addUnsplit('T15', 15, blank.id, '-33.00', f.catX.id, f.projB.id)
  expect((await runList({ categoryId: f.catX.id })).totals).toBeUndefined()
})

it('case 8: stale split parent T11 contributes nothing to parent-field filters', async () => {
  const byCategory = await runList({ categoryId: f.catX.id })
  expect(byCategory.labels).not.toContain('T11')
  const byProject = await runList({ projectId: f.projA.id })
  expect(byProject.labels).not.toContain('T11')
  expect(byCategory.totals).toEqual([
    { currency: 'EUR', netActivity: '-225.00', entryCount: 8, lineCount: 9 },
    { currency: 'GBP', netActivity: '-40.00', entryCount: 1, lineCount: 1 },
  ])
})

it('case 9: pagination counts transactions; totals identical across pages', async () => {
  await db.transaction.createMany({
    data: Array.from({ length: 192 }, (_, i) => ({
      accountId: f.eur.id, date: day(20), amount: '-1.00', description: 'R1A bulk',
      categoryId: f.catX.id, projectId: f.projB.id,
      duplicateHash: `r1a-${f.token}-bulk-${i}`, rawData: {},
    })),
  })
  const filters = { categoryId: f.catX.id }
  const page1 = await runList(filters, { skip: 0, take: 50 })
  const page2 = await runList(filters, { skip: 50, take: 50 })
  expect(page1.total).toBe(201)
  expect(page2.total).toBe(201)
  expect(page1.labels).toHaveLength(50)
  expect(new Set([...page1.ids, ...page2.ids]).size).toBe(100)
  const expected: CurrencyTotal[] = [
    { currency: 'EUR', netActivity: '-417.00', entryCount: 200, lineCount: 201 },
    { currency: 'GBP', netActivity: '-40.00', entryCount: 1, lineCount: 1 },
  ]
  expect(page1.totals).toEqual(expected)
  expect(page2.totals).toEqual(expected)
})

it('case 10: mixed-sign matching lines net signed (no abs)', async () => {
  await f.addSplit('T13', 13, f.eur.id, '20.00', {}, [
    { amount: '30.00', categoryId: f.catX.id, projectId: f.projA.id },
    { amount: '-10.00', categoryId: f.catX.id, projectId: f.projA.id },
  ])
  const r = await runList({ categoryId: f.catX.id, dateFrom: '2026-01-13', dateTo: '2026-01-13' })
  expect(r.labels).toEqual(['T13'])
  expect(r.totals).toEqual([{ currency: 'EUR', netActivity: '20.00', entryCount: 1, lineCount: 2 }])
})

it('case 11: amount bounds stay on the parent bank amount (B1)', async () => {
  const r = await runList({ categoryId: f.catX.id, amountMax: -90 })
  expect(r.labels).toEqual(['T1', 'T2'])
  expect(r.totals).toEqual([{ currency: 'EUR', netActivity: '-130.00', entryCount: 2, lineCount: 2 }])
})

it('case 12: transaction-level filters AND outside the line clause; search stays parent-level', async () => {
  const byDate = await runList({ categoryId: f.catX.id, dateFrom: '2026-01-03', dateTo: '2026-01-31' })
  expect(byDate.labels).toEqual(['T3', 'T4', 'T6', 'T8', 'T9', 'T10', 'T12'])
  expect(byDate.totals).toEqual([
    { currency: 'EUR', netActivity: '-95.00', entryCount: 6, lineCount: 7 },
    { currency: 'GBP', netActivity: '-40.00', entryCount: 1, lineCount: 1 },
  ])

  const bySearch = await runList({ categoryId: f.catX.id, search: 'R1A T12' })
  expect(bySearch.labels).toEqual(['T12'])
  expect(bySearch.matched.T12).toBe('-20.00')
})

it('case 13: malformed line params fail closed at the shared builder', () => {
  expect(buildTransactionWhereParts(f.userId, { categoryId: '' }).ok).toBe(false)
  expect(buildTransactionWhereParts(f.userId, { categoryGroupId: '  ' }).ok).toBe(false)
  expect(buildTransactionWhereParts(f.userId, { projectId: '' }).ok).toBe(false)
  expect(buildTransactionWhereParts(f.userId, { categoryId: ['a', 'b'] } as never).ok).toBe(false)
})

it('case 14: categoryGroupId deep link — SSR wrapper and API parts build the identical where', async () => {
  const filters: TransactionFilters = { categoryGroupId: f.gx.id }
  const viaWrapper = buildTransactionWhere(f.userId, filters)
  const viaParts = buildTransactionWhereParts(f.userId, filters)
  expect(viaWrapper.ok && viaParts.ok).toBe(true)
  if (viaWrapper.ok && viaParts.ok) expect(viaWrapper.where).toEqual(viaParts.parts.fullWhere)

  const r = await runList(filters)
  expect(r.labels).toContain('T7')
  expect(r.totals?.[0]).toMatchObject({ currency: 'EUR', netActivity: '-230.00' })
})

it('case 15: categoryGroupId survives the returnTo round-trip; traversal still rejected', () => {
  const target = `/transactions?categoryGroupId=${f.gx.id}&categoryId=${f.catX.id}&page=2`
  expect(safeReturnTo(target)).toBe(target)
  expect(safeReturnTo('/transactions?categoryGroupId=%2e%2e%2fsecret')).toBeNull()
  expect(safeReturnTo(`/transactions?categoryGroupId=${f.gx.id}&categoryGroupId=${f.gy.id}`)).toBeNull()
  expect(safeReturnTo('//transactions?categoryGroupId=abc')).toBeNull()
})

it('case 16: a concurrent split edit cannot tear a RepeatableRead snapshot; fresh reads see it', async () => {
  const filters: TransactionFilters = { categoryId: f.catX.id }
  const built = buildTransactionWhereParts(f.userId, filters)
  if (!built.ok) throw new Error(built.error)
  const parts = built.parts

  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  let markEntered!: () => void
  const entered = new Promise<void>((resolve) => { markEntered = resolve })

  const snapshot = db.$transaction(async (tx) => {
    const first = await loadLineTotalsByCurrency(tx, f.userId, parts)
    const firstTotal = await tx.transaction.count({ where: parts.fullWhere })
    markEntered()
    await gate
    const second = await loadLineTotalsByCurrency(tx, f.userId, parts)
    const secondTotal = await tx.transaction.count({ where: parts.fullWhere })
    return { first, second, firstTotal, secondTotal }
  }, { isolationLevel: 'RepeatableRead' })

  await entered
  // Committed concurrent edit: T2's matching X line becomes Y.
  await db.transactionSplit.update({ where: { id: f.t2FirstSplitId }, data: { categoryId: f.catY.id } })
  const fresh = await runList(filters)
  release()

  const snap = await snapshot
  expect(snap.first).toEqual([
    { currency: 'EUR', netActivity: '-225.00', entryCount: 8, lineCount: 9 },
    { currency: 'GBP', netActivity: '-40.00', entryCount: 1, lineCount: 1 },
  ])
  expect(snap.second).toEqual(snap.first)
  expect(snap.secondTotal).toBe(snap.firstTotal)

  expect(fresh.labels).not.toContain('T2')
  expect(fresh.totals).toEqual([
    { currency: 'EUR', netActivity: '-195.00', entryCount: 7, lineCount: 8 },
    { currency: 'GBP', netActivity: '-40.00', entryCount: 1, lineCount: 1 },
  ])
})

it('case 17: promotion collapses two matching lines to one parent line, same net', async () => {
  const filters: TransactionFilters = {
    categoryId: f.catX.id, projectId: f.projB.id, dateFrom: '2026-01-12', dateTo: '2026-01-12',
  }
  const before = await runList(filters)
  expect(before.labels).toEqual(['T12'])
  expect(before.totals).toEqual([{ currency: 'EUR', netActivity: '-20.00', entryCount: 1, lineCount: 2 }])
  expect(before.matched.T12).toBe('-20.00')

  await db.$transaction(async (tx) => {
    await tx.transactionSplit.deleteMany({ where: { transactionId: f.t12Id } })
    await tx.transaction.update({
      where: { id: f.t12Id },
      data: { categoryId: f.catX.id, projectId: f.projB.id },
    })
  })

  const after = await runList(filters)
  expect(after.labels).toEqual(['T12'])
  expect(after.totals).toEqual([{ currency: 'EUR', netActivity: '-20.00', entryCount: 1, lineCount: 1 }])
  expect(after.matched.T12).toBeUndefined()
})

it('case 18: no-filter totals are the parent-basis full set (archived USD included)', async () => {
  const r = await runList({})
  expect(r.total).toBe(12)
  expect(r.labels).toEqual(['T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9', 'T10', 'T11', 'T12'])
  expect(r.totals).toEqual([
    { currency: 'EUR', netActivity: '-400.00', entryCount: 10 },
    { currency: 'GBP', netActivity: '-45.00', entryCount: 1 },
    { currency: 'USD', netActivity: '200.00', entryCount: 1 },
  ])
})
