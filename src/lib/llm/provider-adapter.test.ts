import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  MockLlmProvider,
  OpenRouterLlmProvider,
  getLlmProvider,
  resetMockLlmProviderForTests,
} from './provider-adapter'
import { runToolLoop } from '@/lib/agent/tool-loop'
import { parseStatementRows } from '@/lib/ocr/extract-statement'
import { extractReceiptDataFromImage } from '@/lib/ocr/extract-receipt'

beforeEach(() => {
  resetMockLlmProviderForTests()
})

afterEach(() => {
  vi.unstubAllEnvs()
  resetMockLlmProviderForTests()
})

describe('MockLlmProvider determinism (T21)', () => {
  it('returns identical chat output for identical calls', async () => {
    const provider = new MockLlmProvider()
    const messages = [{ role: 'user' as const, content: 'Summarize spending' }]
    await expect(provider.chat(messages, 'mock-model')).resolves.toBe(await provider.chat(messages, 'mock-model'))
    expect(provider.calls.map((call) => call.method)).toEqual(['chat', 'chat'])
  })

  it('drives the tool-loop with a streamed final answer', async () => {
    const provider = new MockLlmProvider({ streamText: 'mock streamed answer' })
    const result = await runToolLoop({
      messages: [{ role: 'user', content: 'hello' }],
      tools: [],
      dispatchTool: async () => 'unused',
      model: 'mock-model',
      maxRounds: 2,
      onStatus: () => {},
      onToken: () => {},
      provider,
    })
    expect(result.answer).toBe('mock streamed answer')
    expect(provider.calls.map((call) => call.method)).toContain('stream')
  })

  it('streams per-token callbacks deterministically', async () => {
    const provider = new MockLlmProvider({ streamText: 'a b' })
    const seen: string[] = []
    const full = await provider.stream([{ role: 'user', content: 'hi' }], 'mock-model', (token) => seen.push(token))
    expect(full).toBe('a b')
    expect(seen.join('')).toBe('a b')
  })

  it('covers CSV validation through chat output that parses as the validation shape', async () => {
    const provider = new MockLlmProvider()
    const raw = await provider.chat(
      [{ role: 'user', content: 'Validate this CSV column mapping' }],
      'mock-model',
    )
    const parsed = JSON.parse(raw) as Record<string, unknown>
    for (const key of ['dateCol', 'amountCol', 'descCol', 'notesCol', 'amountSign']) {
      expect(parsed, key).toBeDefined()
    }
  })

  it('covers PDF statement extraction through pdfChat output that parseStatementRows accepts', async () => {
    const provider = new MockLlmProvider({
      pdfResponses: [JSON.stringify({ transactions: [{ date: '2026-11-01', description: 'Coffee', amount: -2.5, notes: null }] })],
    })
    const { content } = await provider.pdfChat('extract', 'data:application/pdf;base64,JVBERi0=')
    expect(parseStatementRows(content)).toEqual([{ date: '2026-11-01', description: 'Coffee', amount: -2.5, notes: null }])
  })

  it('covers receipt extraction through imageChat output that the receipt extractor accepts', async () => {
    const provider = new MockLlmProvider({
      imageResponses: [JSON.stringify({
        vendor: 'Cafe', vendorAddress: null, date: '2026-11-01', currency: 'EUR',
        subtotal: 10, tax: null, tip: null, total: 10, paymentMethod: 'visa', items: [], rawCategory: 'dining',
      })],
    })
    const data = await extractReceiptDataFromImage('data:image/jpeg;base64,/9j/', provider)
    expect(data).toMatchObject({ vendor: 'Cafe', currency: 'EUR', total: 10 })
  })

  it('covers the rules-agent path through scripted tool rounds', async () => {
    const provider = new MockLlmProvider()
    provider.enqueueToolResponse({
      content: null,
      tool_calls: [{ id: 'mock-call-1', type: 'function', function: { name: 'finish_analysis', arguments: '{}' } }],
      finish_reason: 'tool_calls',
      usage: { inputTokens: 1, outputTokens: 1 },
    })
    const response = await provider.withTools(
      [{ role: 'user', content: 'suggest rules' }],
      [{ type: 'function', function: { name: 'finish_analysis', description: 'done', parameters: {} } }],
      'mock-model',
    )
    expect(response.tool_calls?.[0]?.function.name).toBe('finish_analysis')
    expect(response.tool_calls?.[0]?.id).toBe('mock-call-1')
  })
})

describe('provider resolution', () => {
  it('defaults to OpenRouter and selects the deterministic mock only when requested', () => {
    expect(getLlmProvider()).toBeInstanceOf(OpenRouterLlmProvider)
    vi.stubEnv('BACKOFFICE_LLM_PROVIDER', 'mock')
    expect(getLlmProvider()).toBeInstanceOf(MockLlmProvider)
    expect(getLlmProvider()).toBe(getLlmProvider())
  })
})
