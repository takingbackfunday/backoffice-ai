import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as rootRoute from './route'
import * as closeRoute from './[closeId]/route'
import * as applyRoute from './[closeId]/allocations/route'
import * as previewRoute from './[closeId]/allocations/preview/route'
import * as prorationRoute from './[closeId]/proration/route'
import * as reportRoute from './[closeId]/report/route'
import * as scheduleERoute from './[closeId]/schedule-e/route'
import * as transactionsRoute from './[closeId]/transactions/route'
import * as snapshotsRoute from './[closeId]/snapshots/route'
import * as batchesRoute from './[closeId]/allocation-batches/route'
import * as batchPreviewRoute from './[closeId]/allocation-batches/preview/route'
import * as batchRoute from './[closeId]/allocation-batches/[batchId]/route'
import * as batchActionRoute from './[closeId]/allocation-batches/[batchId]/[action]/route'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  createTaxClose: vi.fn(), listTaxCloses: vi.fn(), getCloseStatus: vi.fn(),
  previewAllocation: vi.fn(), applyAllocation: vi.fn(), listCloseTransactions: vi.fn(),
  listCloseSnapshots: vi.fn(),
  previewFinalTaxClose: vi.fn(), buildTaxCloseReport: vi.fn(),
  getPolicy: vi.fn(), previewProration: vi.fn(), savePolicy: vi.fn(), deletePolicy: vi.fn(),
  propertyAccountingEnabled: vi.fn(),
  propose: vi.fn(), review: vi.fn(), resolve: vi.fn(),
  previewBulkAllocation: vi.fn(), allocationDisplayLabels: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({
  auth: mocks.auth,
  clerkClient: async () => ({ users: { getUser: async () => ({ publicMetadata: { role: 'owner' } }) } }),
}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/period-locks/guard', () => ({
  periodLocksEnabled: () => false,
  lockedDateFromError: () => null,
  periodLockedMessage: (date: unknown) => String(date),
  LockedClassificationImpact: class LockedClassificationImpact extends Error {},
  PeriodLockError: class PeriodLockError extends Error {},
}))
vi.mock('@/lib/tax-close/service', () => ({
  TaxCloseServiceError: class TaxCloseServiceError extends Error {
    status: number
    code?: string
    constructor(message: string, status = 500, code?: string) { super(message); this.status = status; this.code = code }
  },
  createTaxClose: mocks.createTaxClose, listTaxCloses: mocks.listTaxCloses, getCloseStatus: mocks.getCloseStatus,
  previewAllocation: mocks.previewAllocation, applyAllocation: mocks.applyAllocation,
  listCloseTransactions: mocks.listCloseTransactions, listCloseSnapshots: mocks.listCloseSnapshots,
}))
vi.mock('@/lib/tax-close/report', () => ({
  previewFinalTaxClose: mocks.previewFinalTaxClose, buildTaxCloseReport: mocks.buildTaxCloseReport,
}))
vi.mock('@/lib/tax-close/proration-service', () => ({
  propertyAccountingEnabled: mocks.propertyAccountingEnabled,
  getPolicy: mocks.getPolicy, previewProration: mocks.previewProration,
  savePolicy: mocks.savePolicy, deletePolicy: mocks.deletePolicy,
}))
vi.mock('@/lib/tax-close/allocation-batch-server', () => ({
  allocationBatches: { propose: mocks.propose, review: mocks.review, resolve: mocks.resolve },
}))
vi.mock('@/lib/tax-close/allocation-batches', () => ({
  allocationBatchProposal: { safeParse: (value: unknown) => {
    const ok = !!value && typeof value === 'object' && 'previewVersions' in value && !!value.previewVersions
    return ok ? { success: true, data: value } : { success: false }
  } },
  allocationBatchAction: { safeParse: (value: string) =>
    (['apply', 'discard', 'revert'].includes(value) ? { success: true, data: value } : { success: false }) },
  allocationBatchResolution: { safeParse: (value: { reviewVersion?: string }) =>
    (value?.reviewVersion ? { success: true, data: value } : { success: false }) },
}))
vi.mock('@/lib/tax-close/bulk-allocation-preview', () => ({
  bulkAllocationPreviewInput: { safeParse: (value: unknown) => ({ success: true, data: value }) },
  previewBulkAllocation: mocks.previewBulkAllocation,
}))
vi.mock('@/lib/tax-close/display-labels', () => ({ allocationDisplayLabels: mocks.allocationDisplayLabels }))
vi.mock('@/lib/tax-warnings/service', () => ({ WarningScanError: class WarningScanError extends Error {} }))

const origin = 'https://backoffice.example'
const attended = { origin, cookie: '__session=present' }
const summary = (workspaceId: string | null) => ({
  id: 'close-1', taxYear: 2025, workspaceId, filingOwner: null,
  propertyOwners: { 'prop-1': 'Owner A' }, accountIds: ['acc-1'], status: 'DRAFT',
  createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
})

function makeReport() {
  const property = (workspaceId: string) => ({
    workspaceId, lines: [], line20TotalExpensesCents: 0, line21CandidateNetCents: 0,
    line19Detail: [{ workspaceId, description: 'Other', totalCents: 1 }],
  })
  return {
    closeId: 'close-1', taxYear: 2025, workspaceId: 'prop-1', generatedAt: '2026-01-01T00:00:00.000Z',
    reconciliation: { closeId: 'close-1', taxYear: 2025, workspaceId: 'prop-1', status: 'DRAFT', periods: [], counts: {} },
    bridge: { buckets: {} },
    propertyTotals: [{ workspaceId: 'prop-1', rentIncomeCents: 100, expenseCents: 0, refundableDepositCents: 0 }],
    sharedOverheadTotals: [{ workspaceId: 'overhead-1', rentIncomeCents: 0, expenseCents: 50, refundableDepositCents: 0 }],
    depositBalances: [],
    nonCashAdjustments: [{ workspaceId: 'prop-1', kind: 'DEPOSIT_INCOME', amountCents: 10, label: 'Deposit', currency: 'USD' }],
    taxWarnings: undefined,
    candidateTaxLines: { rentIncomeCents: 100, expenseCents: 50 },
    scheduleE: { disclaimer: 'candidate', properties: [property('prop-1')], sharedOverhead: property('overhead-1') },
    prorationSchedule: {
      revision: 2, method: 'EQUAL', timeWeighted: true, includeLand: false,
      weights: [{ workspaceId: 'prop-1', weight: '1', daysOwned: 365 }],
      allocations: [{ workspaceId: 'prop-1', lineCode: 'LINE_14_REPAIRS', description: null, amountCents: 5 }],
      pool: [], warnings: [],
    },
    unresolvedItems: [{ transactionId: 'tx-9', amountCents: 1, reason: 'unresolved' }],
    allocationVersions: { 'tx-1': 2 },
  }
}

function post(body: unknown, path = '/api/finance/tax-close', headers: Record<string, string> = {}) {
  return new Request(`${origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}
const params = { params: Promise.resolve({ closeId: 'close-1' }) }

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NEXT_PUBLIC_APP_URL', origin)
  vi.stubEnv('TAX_CLOSE_FINAL_APPROVAL_ENABLED', '1')
  mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'session', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.propertyAccountingEnabled.mockReturnValue(true)
})
afterEach(() => vi.unstubAllEnvs())

describe('tax-close create/list/status project aliases', () => {
  it('dual-accepts projectId on create, forwards legacy workspaceId, returns both spellings', async () => {
    mocks.createTaxClose.mockResolvedValue(summary('prop-1'))
    const res = await rootRoute.POST(post({ taxYear: 2025, projectId: 'prop-1', accountIds: ['acc-1'] }))
    expect(res.status).toBe(201)
    const input = mocks.createTaxClose.mock.calls[0][1]
    expect(input).toMatchObject({ workspaceId: 'prop-1' })
    expect(input).not.toHaveProperty('projectId')
    const body = await res.json()
    expect(body.data).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
    expect(body.data.propertyOwners).toEqual({ 'prop-1': 'Owner A' })
  })

  it('accepts legacy workspaceId + explicit null, rejects conflicts', async () => {
    mocks.createTaxClose.mockResolvedValue(summary(null))
    expect((await rootRoute.POST(post({ taxYear: 2025, workspaceId: 'prop-1', accountIds: ['acc-1'] }))).status).toBe(201)
    expect(mocks.createTaxClose.mock.calls[0][1]).toMatchObject({ workspaceId: 'prop-1' })
    expect((await rootRoute.POST(post({ taxYear: 2025, projectId: null, accountIds: ['acc-1'] }))).status).toBe(201)
    expect(mocks.createTaxClose.mock.calls[1][1]).toHaveProperty('workspaceId', null)

    vi.clearAllMocks()
    const conflict = await rootRoute.POST(post({ taxYear: 2025, projectId: 'a', workspaceId: 'b', accountIds: ['acc-1'] }))
    expect(conflict.status).toBe(400)
    expect(mocks.createTaxClose).not.toHaveBeenCalled()
  })

  it('adds projectId to listed closes and close status (null included)', async () => {
    mocks.listTaxCloses.mockResolvedValue([summary('prop-1'), summary(null)])
    const list = await (await rootRoute.GET(new Request(`${origin}/api/finance/tax-close`))).json()
    expect(list.data[0]).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
    expect(list.data[1]).toMatchObject({ workspaceId: null, projectId: null })
    expect(list.data[0].propertyOwners).toEqual({ 'prop-1': 'Owner A' })

    mocks.getCloseStatus.mockResolvedValue({ closeId: 'close-1', taxYear: 2025, workspaceId: 'prop-1', status: 'DRAFT', periods: [], counts: {} })
    const res = await closeRoute.GET(new Request(`${origin}/api/finance/tax-close/close-1`), params)
    expect(res.status).toBe(200)
    expect((await res.json()).data).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
  })
})

describe('tax-close allocation lines dual-accept', () => {
  const line = { amountCents: 100, treatment: 'rent_income' }

  it('preview: forwards nested projectId as workspaceId, returns both in propertyTotals', async () => {
    mocks.previewAllocation.mockResolvedValue({
      transactionId: 'tx-1', proposed: { propertyTotals: [{ workspaceId: 'prop-1' }] }, delta: { propertyTotals: [{ workspaceId: 'prop-2' }] },
    })
    const res = await previewRoute.POST(post({ transactionId: 'tx-1', lines: [{ ...line, projectId: 'prop-1' }, { ...line, workspaceId: 'prop-2', amountCents: 0, treatment: 'expense' }] }, '/x'), params)
    expect(res.status).toBe(200)
    const sent = mocks.previewAllocation.mock.calls[0][1]
    expect(sent.lines[0]).toMatchObject({ workspaceId: 'prop-1' })
    expect(sent.lines[0]).not.toHaveProperty('projectId')
    expect(sent.lines[1]).toMatchObject({ workspaceId: 'prop-2' })
    const data = (await res.json()).data
    expect(data.proposed.propertyTotals[0]).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
    expect(data.delta.propertyTotals[0]).toMatchObject({ workspaceId: 'prop-2', projectId: 'prop-2' })
  })

  it('preview rejects a conflicting nested line before the service', async () => {
    const res = await previewRoute.POST(post({ transactionId: 'tx-1', lines: [{ ...line, projectId: 'a', workspaceId: 'b' }] }, '/x'), params)
    expect(res.status).toBe(400)
    expect(mocks.previewAllocation).not.toHaveBeenCalled()
  })

  it('apply: forwards nested projectId, returns both spellings on lines', async () => {
    mocks.applyAllocation.mockResolvedValue({ setId: 'set-1', lines: [{ ...line, workspaceId: 'prop-1' }] })
    const res = await applyRoute.POST(post({ transactionId: 'tx-1', lines: [{ ...line, projectId: 'prop-1' }], expectedRevision: 0, idempotencyKey: 'k1' }, '/x'), params)
    expect(res.status).toBe(200)
    expect(mocks.applyAllocation.mock.calls[0][1].lines[0]).toMatchObject({ workspaceId: 'prop-1' })
    expect((await res.json()).data.lines[0]).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
  })
})

describe('tax-close proration target aliases', () => {
  const policy = {
    id: 'pol-1', taxCloseId: 'close-1', revision: 2, method: 'CUSTOM_WEIGHTS',
    targetWorkspaceIds: ['prop-a', 'prop-b'], customWeights: { 'prop-a': 1, 'prop-b': 2 },
    timeWeighted: true, includeLand: false, updatedByUserId: 'owner', updatedAt: '2026-01-01T00:00:00.000Z',
  }

  it('PUT dual-accepts targetProjectIds (incl. equal arrays), preserves customWeights keys', async () => {
    mocks.savePolicy.mockImplementation(async (_u: string, _c: string, input: Record<string, unknown>) =>
      ({ ...policy, targetWorkspaceIds: input.targetWorkspaceIds, customWeights: input.customWeights ?? null }))
    const res = await prorationRoute.PUT(post(
      { method: 'CUSTOM_WEIGHTS', targetProjectIds: ['prop-a', 'prop-b'], customWeights: { 'prop-a': 3, 'prop-b': 4 } },
      '/x', attended), params)
    expect(res.status).toBe(200)
    const sent = mocks.savePolicy.mock.calls[0][2]
    expect(sent).toMatchObject({ targetWorkspaceIds: ['prop-a', 'prop-b'] })
    expect(sent).not.toHaveProperty('targetProjectIds')
    expect(sent.customWeights).toEqual({ 'prop-a': 3, 'prop-b': 4 })
    const data = (await res.json()).data
    expect(data.policy.targetWorkspaceIds).toEqual(['prop-a', 'prop-b'])
    expect(data.policy.targetProjectIds).toEqual(['prop-a', 'prop-b'])
    expect(data.policy.customWeights).toEqual({ 'prop-a': 3, 'prop-b': 4 })

    const legacy = await prorationRoute.PUT(post(
      { method: 'EQUAL', targetProjectIds: ['prop-a'], targetWorkspaceIds: ['prop-a'] }, '/x', attended), params)
    expect(legacy.status).toBe(200)
  })

  it('PUT rejects conflicting target arrays', async () => {
    const res = await prorationRoute.PUT(post(
      { method: 'EQUAL', targetProjectIds: ['prop-a'], targetWorkspaceIds: ['prop-b'] }, '/x', attended), params)
    expect(res.status).toBe(400)
    expect(mocks.savePolicy).not.toHaveBeenCalled()
  })

  it('GET returns both spellings on policy and live preview weights/allocations', async () => {
    mocks.getPolicy.mockResolvedValue(policy)
    mocks.previewProration.mockResolvedValue({
      result: {
        weights: [{ workspaceId: 'prop-a', weight: '1', daysOwned: 365 }],
        allocations: [{ workspaceId: 'prop-a', lineCode: 'LINE_14_REPAIRS', amountCents: 5 }],
        pool: [], warnings: [],
      }, error: null,
    })
    const res = await prorationRoute.GET(new Request(`${origin}/x`), params)
    const data = (await res.json()).data
    expect(data.policy).toMatchObject({ targetWorkspaceIds: ['prop-a', 'prop-b'], targetProjectIds: ['prop-a', 'prop-b'] })
    expect(data.policy.customWeights).toEqual({ 'prop-a': 1, 'prop-b': 2 })
    expect(data.preview.result.weights[0]).toMatchObject({ workspaceId: 'prop-a', projectId: 'prop-a' })
    expect(data.preview.result.allocations[0]).toMatchObject({ workspaceId: 'prop-a', projectId: 'prop-a' })
  })
})

describe('tax-close live reports expose both spellings', () => {
  it('report route aliases nested live sites, preserves dynamic keys and hash', async () => {
    const hash = 'f'.repeat(64)
    mocks.previewFinalTaxClose.mockResolvedValue({
      report: makeReport(),
      finalReview: { blockers: [], unreadyPeriods: 0, previewHash: hash },
    })
    const res = await reportRoute.GET(new Request(`${origin}/x`), params)
    expect(res.status).toBe(200)
    const data = (await res.json()).data
    expect(data).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
    expect(data.reconciliation).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
    expect(data.propertyTotals[0]).toMatchObject({ projectId: 'prop-1' })
    expect(data.sharedOverheadTotals[0]).toMatchObject({ projectId: 'overhead-1' })
    expect(data.nonCashAdjustments[0]).toMatchObject({ projectId: 'prop-1' })
    expect(data.scheduleE.properties[0]).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
    expect(data.scheduleE.properties[0].line19Detail[0]).toMatchObject({ projectId: 'prop-1' })
    expect(data.scheduleE.sharedOverhead).toMatchObject({ workspaceId: 'overhead-1', projectId: 'overhead-1' })
    expect(data.scheduleE.sharedOverhead.line19Detail[0]).toMatchObject({ projectId: 'overhead-1' })
    expect(data.prorationSchedule.weights[0]).toMatchObject({ projectId: 'prop-1' })
    expect(data.prorationSchedule.allocations[0]).toMatchObject({ projectId: 'prop-1' })
    expect(data.allocationVersions).toEqual({ 'tx-1': 2 })
    expect(data.finalReview.previewHash).toBe(hash)
  })

  it('schedule-e route aliases properties and proration schedule', async () => {
    mocks.buildTaxCloseReport.mockResolvedValue(makeReport())
    const res = await scheduleERoute.GET(new Request(`${origin}/x`), params)
    const data = (await res.json()).data
    expect(data.scheduleE.properties[0]).toMatchObject({ projectId: 'prop-1' })
    expect(data.scheduleE.sharedOverhead.line19Detail[0]).toMatchObject({ projectId: 'overhead-1' })
    expect(data.prorationSchedule.allocations[0]).toMatchObject({ projectId: 'prop-1' })
  })

  it('transactions route aliases splits and allocation lines, keeps null allocation', async () => {
    mocks.listCloseTransactions.mockResolvedValue({
      items: [
        { id: 'tx-1', splits: [{ id: 's1', workspaceId: 'prop-1' }], allocation: { version: 1, lines: [{ workspaceId: 'prop-2' }] } },
        { id: 'tx-2', splits: [], allocation: null },
      ],
    })
    const res = await transactionsRoute.GET(new Request(`${origin}/x`), params)
    const data = (await res.json()).data
    expect(data[0].splits[0]).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
    expect(data[0].allocation.lines[0]).toMatchObject({ workspaceId: 'prop-2', projectId: 'prop-2' })
    expect(data[1].allocation).toBeNull()
  })
})

describe('tax-close bulk preview and batches', () => {
  it('bulk preview POST aliases candidates/groups and preserves labels', async () => {
    mocks.previewBulkAllocation.mockResolvedValue({
      closeId: 'close-1', year: 2025, selectedCount: 1, exceptionCount: 1, groupCount: 1, nextOffset: null,
      candidates: [{ transactionId: 'tx-1', workspaceId: 'prop-1' }],
      groups: [{ treatment: 'rent_income', workspaceId: 'prop-1', categoryId: 'cat-1', exampleIds: ['tx-1'] }],
      exceptions: [{ transactionId: 'tx-2', reason: 'MOVEMENT' }],
    })
    mocks.allocationDisplayLabels.mockResolvedValue({
      transaction: new Map([['tx-1', 'Coffee']]), category: new Map([['cat-1', 'Rent']]),
    })
    const res = await batchPreviewRoute.POST(post({ ownerMap: { 'prop-1': 'Owner A' } }, '/x', attended), params)
    expect(res.status).toBe(200)
    expect(mocks.previewBulkAllocation.mock.calls[0][1].ownerMap).toEqual({ 'prop-1': 'Owner A' })
    const data = (await res.json()).data
    expect(data.candidates[0]).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
    expect(data.groups[0]).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
    expect(data.labels).toEqual({ transactions: { 'tx-1': 'Coffee' }, categories: { 'cat-1': 'Rent' } })
  })

  const receipt = {
    id: 'batch-1', closeId: 'close-1', status: 'pending', reviewVersion: 'b'.repeat(64),
    groups: [{ treatment: 'rent_income', workspaceId: 'prop-1', categoryId: 'cat-1' }],
  }

  it('propose returns aliased groups and preserves ownerMap keys', async () => {
    mocks.propose.mockResolvedValue(receipt)
    const res = await batchesRoute.POST(post({
      requestId: '11111111-1111-4111-8111-111111111111', selection: ['tx-1'],
      previewVersions: { 'tx-1': 'f'.repeat(64) }, ownerMap: { 'prop-1': 'Owner A' },
    }, '/x', attended), params)
    expect(res.status).toBe(200)
    expect(mocks.propose.mock.calls[0][1].ownerMap).toEqual({ 'prop-1': 'Owner A' })
    const data = (await res.json()).data
    expect(data.reviewVersion).toBe(receipt.reviewVersion)
    expect(data.groups[0]).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
  })

  it('review aliases live copies while fingerprints/version stay untouched', async () => {
    const fingerprint = ['tx-1', 'acc-1', '2025-01-01', 100, '2025-01-02T00:00:00.000Z', 'cat-1', 'prop-1', null, null, 0, 0]
    mocks.review.mockResolvedValue({
      summary: receipt, reviewVersion: receipt.reviewVersion, isStale: false,
      rows: [{ sourceFingerprint: [...fingerprint], line: { amountCents: 100, treatment: 'rent_income', workspaceId: 'prop-1' }, offset: false }],
      groups: receipt.groups, exceptions: [{ transactionId: 'tx-2', reason: 'MOVEMENT' }],
    })
    const res = await batchRoute.GET(new Request(`${origin}/x`),
      { params: Promise.resolve({ closeId: 'close-1', batchId: '11111111-1111-4111-8111-111111111111' }) })
    const data = (await res.json()).data
    expect(data.reviewVersion).toBe(receipt.reviewVersion)
    expect(data.rows[0].sourceFingerprint).toEqual(fingerprint)
    expect(data.rows[0].line).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
    expect(data.groups[0]).toMatchObject({ projectId: 'prop-1' })
    expect(data.summary.groups[0]).toMatchObject({ projectId: 'prop-1' })
    expect(data.exceptions).toEqual([{ transactionId: 'tx-2', reason: 'MOVEMENT' }])
  })

  it('resolve returns aliased receipt groups', async () => {
    mocks.resolve.mockResolvedValue({ ...receipt, status: 'applied' })
    const res = await batchActionRoute.POST(post({ reviewVersion: 'a'.repeat(64) }, '/x', attended),
      { params: Promise.resolve({ closeId: 'close-1', batchId: '11111111-1111-4111-8111-111111111111', action: 'apply' }) })
    expect(res.status).toBe(200)
    const data = (await res.json()).data
    expect(data.status).toBe('applied')
    expect(data.groups[0]).toMatchObject({ workspaceId: 'prop-1', projectId: 'prop-1' })
  })
})

describe('preserved payloads stay unchanged', () => {
  it('snapshot list is returned byte-identical in shape (no project alias added)', async () => {
    const snapshots = [{
      id: 'snap-1', revision: 1, contentHash: 'a'.repeat(64), isDraft: false, taxMapVersion: '2026.1',
      createdAt: '2026-01-01T00:00:00.000Z',
      payload: { scope: { workspaceId: 'prop-1' }, totals: { propertyTotals: [{ workspaceId: 'prop-1' }] } },
    }]
    mocks.listCloseSnapshots.mockResolvedValue(snapshots)
    const res = await snapshotsRoute.GET(new Request(`${origin}/x`), params)
    const text = await res.text()
    expect(JSON.parse(text).data).toEqual(snapshots)
    expect(text).not.toContain('projectId')
  })
})
