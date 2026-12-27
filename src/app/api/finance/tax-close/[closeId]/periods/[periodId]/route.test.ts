import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GET } from './route'
import { TaxCloseServiceError } from '@/lib/tax-close/service'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  getStatementPeriodDetail: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/tax-close/service', () => ({
  getStatementPeriodDetail: mocks.getStatementPeriodDetail,
  TaxCloseServiceError: class extends Error {
    constructor(message: string, readonly status = 400, readonly code?: string) {
      super(message)
    }
  },
}))

const origin = 'https://backoffice.example'

function read(closeId = 'close-1', periodId = 'period-1') {
  return GET(new Request(`${origin}/api/finance/tax-close/${closeId}/periods/${periodId}`, {
    headers: { cookie: '__session=present' },
  }), { params: Promise.resolve({ closeId, periodId }) })
}

const detail = {
  periodId: 'period-1', closeId: 'close-1', accountId: 'acct-1', period: '2025-01',
  currency: 'EUR', status: 'reconciled',
  openingBalanceCents: 100_000, closingBalanceCents: 130_000, statementActivityCents: 30_000,
  attestationKind: null, attestationNote: null, attestedAt: null, attestedVia: null,
  sourceEvidence: 'january-statement.pdf',
  lines: [], timingItems: [], ledgerEntries: [],
  preview: {
    basis: 'bank_comparison', status: 'reconciled', storedStatus: 'reconciled',
    staleAgainstStoredStatus: false, asOf: '2026-12-27T10:00:00.000Z', statementProvided: true,
    statementActivityCents: 30_000, ledgerActivityCents: 30_000,
    openingBalanceCents: 100_000, closingBalanceCents: 130_000, expectedClosingCents: 130_000,
    balanceDifferenceCents: 0, balanceTies: true,
    matches: [], unmatchedStatementLineIds: [], unmatchedLedgerEntryIds: [], unexplainedLedgerEntryIds: [],
    timingItems: [], unexplainedDifferenceCents: 0, reasons: [],
  },
}

describe('GET statement period detail route (D3)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.auth.mockResolvedValue({ userId: 'owner', sessionId: 'session' })
    mocks.getStatementPeriodDetail.mockResolvedValue(detail)
  })

  it('returns the detail (with preview) when the period belongs to the URL close', async () => {
    const res = await read()
    expect(res.status).toBe(200)
    expect(mocks.getStatementPeriodDetail).toHaveBeenCalledWith('owner', 'period-1')
    const body = await res.json()
    expect(body.data).toMatchObject({ periodId: 'period-1', closeId: 'close-1' })
    expect(body.data.preview).toMatchObject({ basis: 'bank_comparison', status: 'reconciled' })
  })

  it('returns 404 Record not found when the period belongs to another close', async () => {
    const res = await read('close-other')
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ data: null, error: 'Record not found.' })
  })

  it('passes through the service 404 for a missing or foreign period', async () => {
    mocks.getStatementPeriodDetail.mockRejectedValue(new TaxCloseServiceError('Record not found.', 404))
    const res = await read()
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ data: null, error: 'Record not found.' })
  })

  it('rejects unauthenticated requests without calling the service', async () => {
    mocks.auth.mockResolvedValue({ userId: null, sessionId: null })
    const res = await read()
    expect(res.status).toBe(401)
    expect(mocks.getStatementPeriodDetail).not.toHaveBeenCalled()
  })
})
