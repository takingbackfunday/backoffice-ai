import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { changeSets } from '@/lib/finance/ledger-change-sets/server'
import { loadUserRules } from '@/lib/rules/user-rules'
import { categorizeRows } from '@/lib/rules/categorize-batch'
import { applyInput, listInput, listRules, previewInput, ruleRevision, runInput } from './saved-rule-domain'
import { applyRuleChange, previewRuleChange } from './saved-rule-service'
import { toolOutputs } from './output-schemas'

// The ledger test config validates this URL before loading the test.
vi.mock('@/lib/prisma', async () => {
  const { PrismaClient } = await import('@/generated/prisma/client')
  const { PrismaPg } = await import('@prisma/adapter-pg')
  return { prisma: new PrismaClient({ adapter: new PrismaPg({
    connectionString: process.env.LEDGER_CHANGE_SETS_TEST_DATABASE_URL!,
  }) }) }
})

beforeAll(() => {
  vi.stubEnv('ENCRYPTION_SECRET', randomUUID())
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await prisma.$disconnect()
})

async function fixture() {
  const userId = `owner-${randomUUID()}`
  const group = await prisma.categoryGroup.create({ data: { userId, name: 'Expenses' } })
  const category = await prisma.category.create({ data: { userId, groupId: group.id, name: 'Software' } })
  const institution = await prisma.institutionSchema.create({ data: { name: 'Test', country: 'US', csvMapping: {} } })
  const account = await prisma.account.create({ data: {
    userId, name: 'Checking', currency: 'USD', type: 'CHECKING', institutionSchemaId: institution.id,
  } })
  const scope = { accountIds: [account.id], dateFrom: '2026-11-01', dateTo: '2026-11-30' }
  const row = await prisma.transaction.create({ data: {
    accountId: account.id, description: 'ACME Hosting', amount: '-20.00', date: new Date(scope.dateFrom),
    duplicateHash: randomUUID(), rawData: {},
  } })
  const change = { op: 'create', draftId: randomUUID(), definition: {
    name: 'Hosting', categoryId: category.id, isActive: true, priority: 40,
    conditions: { op: 'and', defs: [{ field: 'description', operator: 'contains', value: 'ACME Hosting' }] },
  } }
  const request = previewInput.parse({ change, scope })
  const preview = await previewRuleChange(userId, request)
  toolOutputs.preview_rule_change.parse(preview)
  const apply = applyInput.parse({ ...request, requestId: randomUUID(), previewHash: preview.previewHash, expiresAt: preview.expiresAt })
  return { userId, category, row, scope, apply }
}

it('saves once under concurrent retries and separates future automation from reviewed ledger edits', async () => {
  const { userId, category, row, scope, apply } = await fixture()
  expect(await loadUserRules(userId)).toHaveLength(0)
  const receipts = await Promise.all([applyRuleChange(userId, apply), applyRuleChange(userId, apply)])
  expect(receipts[0].id).toBe(receipts[1].id)
  for (const receipt of receipts) toolOutputs.apply_rule_change.parse(receipt)
  expect(receipts.map(r => r.replayed).sort()).toEqual([false, true])
  expect(await prisma.savedRuleChangeReceipt.count({ where: { userId } })).toBe(1)
  const rules = await loadUserRules(userId)
  expect(rules).toHaveLength(1)
  expect(categorizeRows([{
    description: row.description, amount: -20, accountName: 'Checking', currency: 'USD',
    date: row.date.toISOString(), duplicateHash: row.duplicateHash,
  }], rules)[0].suggestedCategoryId).toBe(category.id)
  const saved = await prisma.categorizationRule.findFirstOrThrow({ where: { userId } })
  const listing = await listRules(userId, listInput.parse({ ruleId: saved.id }))
  toolOutputs.list_categorization_rules.parse(JSON.parse(JSON.stringify(listing)))
  expect(listing.items[0].revision).toBe(ruleRevision(saved))
  expect(listing.items[0]).not.toHaveProperty('userId')
  const proposal = await changeSets.proposeSavedRuleRun(userId, runInput.parse({
    scope, ruleId: saved.id, expectedRevision: ruleRevision(saved), requestId: randomUUID(),
  }))
  expect(proposal.changedCount).toBe(1)
  toolOutputs.propose_saved_rule_run.parse(JSON.parse(JSON.stringify(proposal)))
  const read = () => prisma.transaction.findUniqueOrThrow({ where: { id: row.id } })
  expect(await read()).toEqual(row)
  const review = await changeSets.review(userId, proposal.id)
  await changeSets.resolve(userId, proposal.id, review.reviewVersion, 'apply')
  expect((await read()).categoryId).toBe(category.id)
})

it('refuses cross-owner writes and competing edits without leaving a receipt', async () => {
  const { userId, apply, row } = await fixture()
  await expect(applyRuleChange(`other-${userId}`, apply)).rejects.toThrow()
  await prisma.transaction.update({ where: { id: row.id }, data: { description: 'Different merchant' } })
  await expect(applyRuleChange(userId, apply)).rejects.toThrow()
  expect(await prisma.savedRuleChangeReceipt.count({ where: { userId } })).toBe(0)
  expect(await prisma.categorizationRule.count({ where: { userId } })).toBe(0)
})

it('preserves omitted fields on pause, detects intervening app edits and replays a deletion', async () => {
  const { userId, apply } = await fixture()
  await applyRuleChange(userId, apply)
  const read = () => prisma.categorizationRule.findFirstOrThrow({ where: { userId } })
  const original = await read()
  const prepare = async (op: 'update' | 'delete') => {
    const change = {
      op, ruleId: original.id, expectedRevision: ruleRevision(await read()),
      ...(op === 'update' ? { patch: { isActive: false } } : {}),
    }
    const { previewHash, expiresAt } = await previewRuleChange(userId, previewInput.parse({ change }))
    return applyInput.parse({ change, previewHash, expiresAt, requestId: randomUUID() })
  }
  const stale = await prepare('update')
  await prisma.categorizationRule.update({ where: { id: original.id }, data: { priority: 12 } })
  await expect(applyRuleChange(userId, stale)).rejects.toThrow()
  expect((await read()).isActive).toBe(true)
  await applyRuleChange(userId, await prepare('update'))
  expect(await read()).toMatchObject({
    priority: 12, isActive: false, categoryId: original.categoryId, conditions: original.conditions,
  })
  const deletion = await prepare('delete')
  const receipt = await applyRuleChange(userId, deletion)
  expect(await applyRuleChange(userId, deletion)).toMatchObject({ id: receipt.id, replayed: true })
  expect(await prisma.categorizationRule.count({ where: { userId } })).toBe(0)
})
