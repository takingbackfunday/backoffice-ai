/**
 * Stage C C7 — LLM provider test double (HA-M8, T21).
 *
 * Wraps every OpenRouter call path (chat, tool-loop, streaming, CSV
 * validation, PDF/receipt extraction, rules-agent) behind one minimal
 * `LlmProvider` interface so CI can run without network or API keys.
 *
 * Production still defaults to OpenRouter. `getLlmProvider()` returns the
 * deterministic `MockLlmProvider` only when `BACKOFFICE_LLM_PROVIDER=mock`
 * (or the legacy `MOCK_LLM=1` alias); otherwise the OpenRouter adapter.
 * The adapter itself never reads MCP feature flags — `MCP_REVIEW_HANDOFF_ENABLED`
 * gates the external review MCP tools, not model selection.
 */

import {
  DEEPSEEK_MODEL,
  openrouterChat,
  openrouterImageChat,
  openrouterPdfChat,
  openrouterStream,
  openrouterWithTools,
  type ChatMessage,
  type ChatResponse,
  type ImageChatOptions,
  type ImageChatResult,
  type OpenRouterRequestOptions,
  type PdfChatOptions,
  type PdfChatResult,
  type ToolDefinition,
} from './openrouter'

export type { ChatMessage, ChatResponse, ImageChatOptions, ImageChatResult, PdfChatOptions, PdfChatResult, ToolDefinition }

/**
 * Minimal provider surface. Signatures mirror `openrouter.ts` exactly so
 * existing call sites can switch to a provider without re-plumbing args.
 */
export interface LlmProvider {
  chat(
    messages: { role: 'user' | 'assistant' | 'system'; content: string }[],
    model?: string,
    maxTokens?: number,
    timeoutMs?: number,
  ): Promise<string>
  withTools(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    model?: string,
    options?: OpenRouterRequestOptions,
  ): Promise<ChatResponse>
  stream(messages: ChatMessage[], model: string, onToken: (text: string) => void): Promise<string>
  imageChat(systemPrompt: string, imageUrl: string, options?: ImageChatOptions): Promise<ImageChatResult>
  pdfChat(systemPrompt: string, pdfDataUri: string, options?: PdfChatOptions): Promise<PdfChatResult>
}

/** Production provider — pure delegation to `openrouter.ts`, no logic. */
export class OpenRouterLlmProvider implements LlmProvider {
  chat(
    messages: { role: 'user' | 'assistant' | 'system'; content: string }[],
    model: string = DEEPSEEK_MODEL,
    maxTokens = 4096,
    timeoutMs?: number,
  ): Promise<string> {
    return openrouterChat(messages, model, maxTokens, timeoutMs)
  }
  withTools(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    model: string = DEEPSEEK_MODEL,
    options: OpenRouterRequestOptions = {},
  ): Promise<ChatResponse> {
    return openrouterWithTools(messages, tools, model, options)
  }
  stream(messages: ChatMessage[], model: string, onToken: (text: string) => void): Promise<string> {
    return openrouterStream(messages, model, onToken)
  }
  imageChat(systemPrompt: string, imageUrl: string, options: ImageChatOptions = {}): Promise<ImageChatResult> {
    return openrouterImageChat(systemPrompt, imageUrl, options)
  }
  pdfChat(systemPrompt: string, pdfDataUri: string, options: PdfChatOptions = {}): Promise<PdfChatResult> {
    return openrouterPdfChat(systemPrompt, pdfDataUri, options)
  }
}

export interface MockLlmScript {
  chatResponses?: string[]
  /** Queued tool-loop turns; falls through to a final answer when empty. */
  toolResponses?: ChatResponse[]
  streamText?: string
  imageResponses?: string[]
  pdfResponses?: string[]
}

export interface LlmCallRecord {
  method: 'chat' | 'withTools' | 'stream' | 'imageChat' | 'pdfChat'
  model: string | null
}

/**
 * Deterministic double for CI. No network, no randomness, no wall-clock in
 * outputs: identical calls always produce identical content, usage and
 * tool-call IDs (`mock-call-1`, `mock-call-2`, ...). Script queues are
 * consumed in order; with no script each method returns a fixed fallback
 * that call sites can parse (CSV/statement JSON, receipt JSON, tool hints).
 */
export class MockLlmProvider implements LlmProvider {
  readonly calls: LlmCallRecord[] = []
  private chatQueue: string[]
  private toolQueue: ChatResponse[]
  private imageQueue: string[]
  private pdfQueue: string[]
  private streamText: string
  private toolCallSeq = 0

  constructor(script: MockLlmScript = {}) {
    this.chatQueue = [...(script.chatResponses ?? [])]
    this.toolQueue = [...(script.toolResponses ?? [])]
    this.imageQueue = [...(script.imageResponses ?? [])]
    this.pdfQueue = [...(script.pdfResponses ?? [])]
    this.streamText = script.streamText ?? 'mock final answer'
  }

  enqueueChat(content: string): void {
    this.chatQueue.push(content)
  }
  enqueueToolResponse(response: ChatResponse): void {
    this.toolQueue.push(response)
  }
  enqueueImage(content: string): void {
    this.imageQueue.push(content)
  }
  enqueuePdf(content: string): void {
    this.pdfQueue.push(content)
  }

  reset(): void {
    this.calls.length = 0
    this.chatQueue = []
    this.toolQueue = []
    this.imageQueue = []
    this.pdfQueue = []
    this.streamText = 'mock final answer'
    this.toolCallSeq = 0
  }

  async chat(
    messages: { role: 'user' | 'assistant' | 'system'; content: string }[],
    model: string = DEEPSEEK_MODEL,
    _maxTokens = 4096,
    _timeoutMs?: number,
  ): Promise<string> {
    this.calls.push({ method: 'chat', model })
    const scripted = this.chatQueue.shift()
    if (scripted !== undefined) return scripted
    return mockChatContent(messages)
  }

  async withTools(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    model: string = DEEPSEEK_MODEL,
    _options: OpenRouterRequestOptions = {},
  ): Promise<ChatResponse> {
    this.calls.push({ method: 'withTools', model })
    const scripted = this.toolQueue.shift()
    if (scripted !== undefined) return scripted
    // Deterministic default: first suggest the first available tool once,
    // then answer. Tests that need a pure answer enqueue one explicitly.
    if (tools.length > 0 && !messages.some((m) => m.role === 'tool')) {
      const tool = tools[0]
      return {
        content: null,
        tool_calls: this.mockToolCall(tool.function.name, {}),
        finish_reason: 'tool_calls',
        usage: { inputTokens: 1, outputTokens: 1 },
      }
    }
    return {
      content: 'mock final answer',
      tool_calls: null,
      finish_reason: 'stop',
      usage: { inputTokens: 1, outputTokens: 1 },
    }
  }

  async stream(messages: ChatMessage[], model: string, onToken: (text: string) => void): Promise<string> {
    this.calls.push({ method: 'stream', model })
    void messages
    const text = this.streamText
    const tokens = text.match(/[^ ]+ ?/g) ?? [text]
    for (const token of tokens) onToken(token)
    return text
  }

  async imageChat(systemPrompt: string, imageUrl: string, options: ImageChatOptions = {}): Promise<ImageChatResult> {
    this.calls.push({ method: 'imageChat', model: options.model ?? DEEPSEEK_MODEL })
    void systemPrompt
    void imageUrl
    const content = this.imageQueue.shift() ?? mockReceiptContent()
    return { content, usage: { inputTokens: 1, outputTokens: 1 } }
  }

  async pdfChat(systemPrompt: string, pdfDataUri: string, options: PdfChatOptions = {}): Promise<PdfChatResult> {
    this.calls.push({ method: 'pdfChat', model: options.model ?? DEEPSEEK_MODEL })
    void systemPrompt
    void pdfDataUri
    return { content: this.pdfQueue.shift() ?? '{"transactions":[]}', usage: { inputTokens: 1, outputTokens: 1 } }
  }

  private mockToolCall(name: string, args: Record<string, unknown>): ChatResponse['tool_calls'] {
    this.toolCallSeq += 1
    return [
      {
        id: `mock-call-${this.toolCallSeq}`,
        type: 'function',
        function: { name, arguments: JSON.stringify(args) },
      },
    ]
  }
}

function mockChatContent(
  messages: { role: 'user' | 'assistant' | 'system'; content: string }[],
): string {
  const joined = messages.map((m) => m.content).join('\n').toLowerCase()
  // CSV mapping validation expects a JSON object; statement parsing expects
  // {"transactions":[...]}; receipts expect the receipt shape. Match by
  // prompt language so each path gets parseable output without scripting.
  if (joined.includes('csv') || joined.includes('column')) {
    return JSON.stringify({
      dateCol: { col: null, confidence: 0, reason: 'mock validation' },
      amountCol: { col: null, confidence: 0, reason: 'mock validation' },
      descCol: { col: null, confidence: 0, reason: 'mock validation' },
      notesCol: { col: null, confidence: 0, reason: 'mock validation' },
      amountSign: { value: 'normal', confidence: 0, reason: 'mock validation' },
    })
  }
  if (joined.includes('statement') || joined.includes('transaction')) {
    return '{"transactions":[]}'
  }
  if (joined.includes('receipt')) {
    return mockReceiptContent()
  }
  return 'mock final answer'
}

function mockReceiptContent(): string {
  return JSON.stringify({
    vendor: null,
    vendorAddress: null,
    date: null,
    currency: null,
    subtotal: null,
    tax: null,
    tip: null,
    total: null,
    paymentMethod: null,
    items: [],
    rawCategory: null,
  })
}

let sharedMock: MockLlmProvider | null = null
let sharedOpenRouter: OpenRouterLlmProvider | null = null

/** Shared deterministic instance for `BACKOFFICE_LLM_PROVIDER=mock` runs. */
export function getMockLlmProvider(): MockLlmProvider {
  if (!sharedMock) sharedMock = new MockLlmProvider()
  return sharedMock
}

/** Resolve the provider for this process (mock for CI, OpenRouter otherwise). */
export function getLlmProvider(override?: LlmProvider): LlmProvider {
  if (override) return override
  const wantMock = process.env.BACKOFFICE_LLM_PROVIDER === 'mock' || process.env.MOCK_LLM === '1'
  if (wantMock) return getMockLlmProvider()
  if (!sharedOpenRouter) sharedOpenRouter = new OpenRouterLlmProvider()
  return sharedOpenRouter
}

/** Reset the shared mock between tests. Production code never calls this. */
export function resetMockLlmProviderForTests(): void {
  sharedMock?.reset()
  sharedMock = null
}
