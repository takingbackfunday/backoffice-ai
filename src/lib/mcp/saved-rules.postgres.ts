import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { changeSets } from '@/lib/finance/ledger-change-sets/server'
import { loadUserRules } from '@/lib/rules/user-rules'
import { categorizeRows } from '@/lib/rules/categorize-batch'
import { applyInput, listInput, listRules, previewInput, ruleRevision, runInput } from './saved-rule-domain'
import { applyRuleChange, previewRuleChange } from './saved-rule-service'
import { toolOutputs } from './output-schemas'
import { POST as payeeOffer } from '@/app/api/rules/payee/route'

const owner = vi.hoisted(() => ({ userId: '' }))
vi.mock('@clerk/nextjs/server', () => ({
  auth: async () => ({ userId: owner.userId, sessionClaims: { metadata: { role: 'owner' } } }),
}))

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

it('compares import and ledger winners, invalidates changed priorities, and saves without rewriting history', async () => {
  const { userId, row, apply, scope } = await fixture()
  const payee = await prisma.payee.create({ data: { userId, name: 'Hosting vendor' } })
  const linked = await prisma.transaction.update({ where: { id: row.id }, data: { payeeId: payee.id } })
  const earlier = await prisma.categorizationRule.create({ data: {
    userId, name: 'Existing Payee', priority: 10, categoryName: 'Other',
    conditions: { all: [{ field: 'payeeName', operator: 'equals', value: payee.name }] },
  } })
  const request = previewInput.parse({ change: apply.change, scope })
  const preview = await previewRuleChange(userId, request)
  const output = toolOutputs.preview_rule_change.parse(preview)
  expect(output).toMatchObject({
    simulation: {
      basis: 'ledger', target: { after: { wins: 0, shadowedMatches: 1 } },
      importEquivalent: { target: { after: { wins: 1, shadowedMatches: 0 } }, actionChanges: 1 },
    },
    warning: expect.stringContaining('without linked payees or tags'),
  })
  const save = (p: typeof preview) => applyRuleChange(userId, applyInput.parse({
    ...request, requestId: randomUUID(), previewHash: p.previewHash, expiresAt: p.expiresAt,
  }))
  await prisma.categorizationRule.update({ where: { id: earlier.id }, data: { priority: 15 } })
  await expect(save(preview)).rejects.toThrow(/stale_preview/)
  expect(await prisma.savedRuleChangeReceipt.count({ where: { userId } })).toBe(0)
  const saved = await save(await previewRuleChange(userId, request))
  const [outsideScope] = categorizeRows([{
    description: row.description, amount: -20, accountName: 'Checking', currency: 'USD',
    date: '2027-01-01', duplicateHash: randomUUID(),
  }], await loadUserRules(userId))
  expect(outsideScope.matchedRuleId).toBe(saved.ruleId)
  expect(await prisma.transaction.findUniqueOrThrow({ where: { id: row.id } })).toEqual(linked)
})

it('saves two reviewed description variants through the web route and keeps both descriptions on future imports', async () => {
  const { userId, scope, row } = await fixture()
  owner.userId = userId
  const payee = await prisma.payee.create({ data: { userId, name: 'Adobe' } })
  const call = (body: object) => payeeOffer(new Request('http://localhost/api/rules/payee', {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  }))
  const draft = {
    draftId: randomUUID(), payeeId: payee.id, categoryId: null, priority: 45,
    variants: ['ADOBE *CREATIVE CLOUD', 'ADOBE SYSTEMS'], scope,
  }
  const preview = async () => {
    const response = await call({ ...draft, action: 'preview' })
    expect(response.status).toBe(200)
    const { previewHash, expiresAt, payeeName, impact } = await response.json()
    expect(impact).toMatchObject({ evaluatedCount: 1, matches: 0, wins: 0 })
    return { previewHash, expiresAt, payeeName }
  }
  const first = await preview()
  expect(first.payeeName).toBe('Adobe')
  await prisma.payee.update({ where: { id: payee.id }, data: { name: 'Adobe Inc' } })
  const requestId = randomUUID()
  const save = ({ previewHash, expiresAt }: Awaited<ReturnType<typeof preview>>) =>
    call({ ...draft, action: 'save', requestId, previewHash, expiresAt })
  expect((await save(first)).status).toBe(409)
  const fresh = await preview()
  expect(fresh.payeeName).toBe('Adobe Inc')
  const saved = await (await save(fresh)).json()
  expect(saved).toMatchObject({ historicalRowsChanged: 0, replayed: false })
  expect(await (await save(fresh)).json()).toEqual({ ...saved, replayed: true })
  expect(await prisma.savedRuleChangeReceipt.findMany({ where: { userId } })).toMatchObject([
    { ruleId: saved.ruleId, approvalChannel: 'web_payee_offer' },
  ])
  const descriptions = ['POS Adobe *Creative Cloud IE', 'ADOBE SYSTEMS', 'Other shop']
  const results = categorizeRows(descriptions.map(description => ({
    description, date: '2027-01-02', amount: -24, duplicateHash: randomUUID(),
  })), await loadUserRules(userId))
  expect(results.map(r => r.description)).toEqual(descriptions)
  expect(results.map(r => r.suggestedPayeeId)).toEqual([payee.id, payee.id, null])
  expect(await prisma.transaction.findMany({ where: { accountId: row.accountId } })).toEqual([row])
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
