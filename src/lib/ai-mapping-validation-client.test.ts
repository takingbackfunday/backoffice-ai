import { describe, expect, it, vi } from 'vitest'
import { requestMappingValidation } from '@/lib/ai-mapping-validation-client'

const params = {
  headers: ['Date', 'Description', 'Amount'],
  sampleRows: [{ Date: '2025-01-01', Description: 'Coffee', Amount: '-3.50' }],
  mapping: { dateCol: 'Date', amountCol: 'Amount', descCol: 'Description', amountSign: 'normal' },
}

function jsonResponse(data: unknown, ok = true) {
  return { ok, json: async () => data } as unknown as Response
}

function mockFetch(prefsData: unknown) {
  const fn = vi.fn<typeof fetch>()
  fn.mockImplementation(async (input) => {
    const url = String(input)
    if (url === '/api/preferences') return jsonResponse({ data: prefsData, error: null })
    if (url === '/api/llm/validate-mapping') {
      return jsonResponse({ data: { dateCol: { col: 'Date', confidence: 99, reason: '' } }, error: null })
    }
    throw new Error(`Unexpected fetch ${url}`)
  })
  return fn
}

describe('requestMappingValidation CSV AI consent (T14)', () => {
  it('posts sample rows when preferences are absent (CSV column help defaults ON)', async () => {
    const fetchImpl = mockFetch({})
    const result = await requestMappingValidation(params, { fetchImpl: fetchImpl as never })
    expect(result.skipped).toBe(false)
    expect(result.data).toMatchObject({ dateCol: { col: 'Date' } })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(String(fetchImpl.mock.calls[0][0])).toBe('/api/preferences')
    expect(String(fetchImpl.mock.calls[1][0])).toBe('/api/llm/validate-mapping')
    const init = fetchImpl.mock.calls[1][1] as RequestInit
    expect(init.method).toBe('POST')
    const body = JSON.parse(String(init.body))
    expect(body.headers).toEqual(params.headers)
    expect(body.sampleRows).toHaveLength(1)
  })

  it('skips validate-mapping when master or CSV consent is explicitly OFF', async () => {
    for (const prefs of [
      { aiSettings: { enabled: false, csvMappingValidation: true } },
      { aiSettings: { enabled: true, csvMappingValidation: false } },
      { aiSettings: { enabled: false, csvMappingValidation: false } },
    ]) {
      const fetchImpl = mockFetch(prefs)
      const result = await requestMappingValidation(params, { fetchImpl: fetchImpl as never })
      expect(result.skipped).toBe(true)
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      expect(fetchImpl.mock.calls.some(c => String(c[0]) === '/api/llm/validate-mapping')).toBe(false)
    }
  })

  it('posts the CSV sample rows when both AI switches are explicitly on', async () => {
    const fetchImpl = mockFetch({ aiSettings: { enabled: true, csvMappingValidation: true } })
    const result = await requestMappingValidation(params, { fetchImpl: fetchImpl as never })
    expect(result.skipped).toBe(false)
    expect(result.data).toMatchObject({ dateCol: { col: 'Date' } })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(String(fetchImpl.mock.calls[1][0])).toBe('/api/llm/validate-mapping')
  })

  it('fails closed (skips) when preferences cannot be loaded and forwards the abort signal', async () => {
    const controller = new AbortController()
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(null, false))
    const result = await requestMappingValidation(params, { fetchImpl: fetchImpl as never, signal: controller.signal })
    expect(result).toEqual({ skipped: true })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect((fetchImpl.mock.calls[0][1] as RequestInit).signal).toBe(controller.signal)
  })
})
