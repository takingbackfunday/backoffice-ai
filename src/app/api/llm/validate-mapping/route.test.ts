import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  prefFind: vi.fn(),
  tenant: vi.fn(),
  chat: vi.fn(),
}))

vi.mock('@clerk/nextjs/server', () => ({ auth: mocks.auth }))
vi.mock('@/lib/prisma', () => ({ prisma: { userPreference: { findUnique: mocks.prefFind } } }))
vi.mock('@/lib/role-guard', () => ({ resolveIsTenantRole: mocks.tenant }))
vi.mock('@/lib/llm/openrouter', () => ({ openrouterChat: mocks.chat, DEEPSEEK_MODEL: 'model' }))
vi.mock('@/lib/log', () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }))

import { POST } from './route'

const body = {
  headers: ['Date', 'Description', 'Amount'],
  sampleRows: [{ Date: '2026-12-01', Description: 'Coffee', Amount: '-3.50' }],
  mapping: { dateCol: 'Date', amountCol: 'Amount', descCol: 'Description', amountSign: 'normal' },
}
const request = () => new Request('http://localhost/api/llm/validate-mapping', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.auth.mockResolvedValue({ userId: 'owner-1', sessionClaims: { metadata: { role: 'owner' } } })
  mocks.tenant.mockResolvedValue(false)
  mocks.chat.mockResolvedValue(JSON.stringify({
    dateCol: { col: 'Date', confidence: 100 }, amountCol: { col: 'Amount', confidence: 100 },
    descCol: { col: 'Description', confidence: 100 }, notesCol: { col: null, confidence: 100 },
    amountSign: { value: 'normal', confidence: 100 },
  }))
})

describe('POST /api/llm/validate-mapping consent', () => {
  it('refuses to send CSV samples without stored one-time consent', async () => {
    mocks.prefFind.mockResolvedValue({ data: {} })
    const res = await POST(request())
    expect(res.status).toBe(403)
    expect(mocks.chat).not.toHaveBeenCalled()
  })

  it('allows CSV samples after explicit consent is stored', async () => {
    mocks.prefFind.mockResolvedValue({ data: { aiSettings: { enabled: true, csvMappingValidation: true } } })
    const res = await POST(request())
    expect(res.status).toBe(200)
    expect(mocks.chat).toHaveBeenCalledTimes(1)
  })
})
