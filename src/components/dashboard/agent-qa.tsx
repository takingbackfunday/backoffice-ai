'use client'

import { useRef, useState, useEffect } from 'react'
import { useRouter, usePathname } from 'next/navigation'
import { useChatStore } from '@/stores/chat-store'
import { usePageContextStore } from '@/stores/page-context-store'
import { findCapability } from '@/lib/agent/site-capabilities-loader'
import { parseReviewCard, type ReviewCardPayload } from '@/lib/chat/review-card'
import { ReviewCardRenderer } from '@/components/chat/review-card-renderer'
import type { LinkPayload } from '@/lib/agent/omni-tools'

type Status = 'idle' | 'running' | 'done' | 'error'

const EXAMPLE_QUESTIONS = [
  'Give me a financial snapshot — income, expenses, top categories, and any patterns worth noting.',
  'What did I spend the most on last month?',
  'Which payee costs me the most overall?',
  'Do I have any overdue tenants?',
  'What is my current portfolio occupancy?',
]

interface Message {
  role: 'user' | 'assistant'
  content: string
  links?: LinkPayload[]
  cards?: ReviewCardPayload[]
  /** History cards render full; live cards degrade until the stream completes (T23). */
  cardsComplete?: boolean
}

/** In-flight exchange shown until it becomes part of the stored `turns`. */
interface LiveExchange {
  user: string
  assistant?: string
  links?: LinkPayload[]
  cards?: ReviewCardPayload[]
}

export function AgentQA() {
  const [question, setQuestion] = useState('')
  const [status, setStatus] = useState<Status>('idle')
  const [statusMsg, setStatusMsg] = useState('')
  const [isStreaming, setIsStreaming] = useState(false)
  const [error, setError] = useState('')
  const [live, setLive] = useState<LiveExchange | null>(null)
  const [linksByContent, setLinksByContent] = useState<Record<string, LinkPayload[]>>({})
  const [cardsByContent, setCardsByContent] = useState<Record<string, ReviewCardPayload[]>>({})
  const esRef = useRef<AbortController | null>(null)
  const pendingLinksRef = useRef<LinkPayload[]>([])
  const pendingCardsRef = useRef<ReviewCardPayload[]>([])
  const missedActionsRef = useRef(false)
  const messagesEndRef = useRef<HTMLDivElement>(null)

  const router = useRouter()
  const pathname = usePathname()
  const { sessionId, turns, addTurn, clearHistory, pendingMessage, clearPendingMessage } = useChatStore()
  const { context } = usePageContextStore()

  // Visible history hydrates from the same `turns` sent to the server.
  const historyMessages: Message[] = turns.map((turn) => ({
    role: turn.role,
    content: turn.content,
    ...(turn.role === 'assistant' && linksByContent[turn.content] ? { links: linksByContent[turn.content] } : {}),
    ...(turn.role === 'assistant' && cardsByContent[turn.content] ? { cards: cardsByContent[turn.content], cardsComplete: true } : {}),
  }))
  const messages: Message[] = [
    ...historyMessages,
    ...(live
      ? [
          { role: 'user' as const, content: live.user },
          ...(live.assistant !== undefined
            ? [{ role: 'assistant' as const, content: live.assistant, links: live.links, cards: live.cards, cardsComplete: false }]
            : []),
        ]
      : []),
  ]

  // Contextual greeting — prefer registered context, fall back to current pathname
  const cap = findCapability(context?.pathname ?? pathname)
  const greetingText =
    context?.entityType && context?.entityName
      ? `I see you're working on ${context.entityType} ${context.entityName}. What would you like to do?`
      : cap?.title
        ? `You're on ${cap.title}. ${cap.jobsToBeDone?.[0] ?? ''} — or ask me anything about your business.`
        : `Ask me about your finances, properties, or clients.`

  // Abort any in-flight stream when the widget unmounts (e.g. close chat).
  useEffect(() => {
    return () => {
      esRef.current?.abort()
      esRef.current = null
    }
  }, [])

  // Auto-submit a pending message (e.g. triggered from another page)
  useEffect(() => {
    if (!pendingMessage) return
    clearPendingMessage()
    ask(pendingMessage)
    // ask is intentionally read at trigger time; only a new pending message should re-run this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingMessage])

  function cancel() {
    esRef.current?.abort()
    esRef.current = null
    setStatus('idle')
    setStatusMsg('')
    setIsStreaming(false)
    setLive(null)
  }

  function ask(q?: string) {
    const q_ = (q ?? question).trim()
    if (!q_) return
    if (q) setQuestion(q)

    cancel()
    setError('')
    setStatus('running')
    setStatusMsg('')
    setIsStreaming(false)
    pendingLinksRef.current = []
    pendingCardsRef.current = []
    missedActionsRef.current = false

    // Optimistically show the user turn in the live exchange.
    setLive({ user: q_ })

    const ac = new AbortController()
    esRef.current = ac

    const { dispatch: _dispatch, ...serializableContext } = context ?? {}
    fetch('/api/agent/omni', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question: q_,
        conversationHistory: turns,
        sessionId,
        ...(context && { pageContext: serializableContext }),
      }),
      signal: ac.signal,
    }).then(async (res) => {
      if (!res.ok || !res.body) {
        setStatus('error')
        setError('Failed to reach the agent.')
        return
      }

      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buf = ''
      let streamedAnswer = ''
      let streamingStarted = false

      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buf += decoder.decode(value, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue
          try {
            const event = JSON.parse(line.slice(6))

            if (event.type === 'status') {
              setStatusMsg(event.message ?? '')
            }

            if (event.type === 'action') {
              const editorDispatch = usePageContextStore.getState().context?.dispatch
              if (editorDispatch) {
                editorDispatch(event.action)
              } else {
                missedActionsRef.current = true
              }
            }

            if (event.type === 'link') {
              const link = event as LinkPayload & { type: string }
              const payload: LinkPayload = { route: link.route, anchor: link.anchor, label: link.label, reason: link.reason }
              pendingLinksRef.current.push(payload)
              if (streamingStarted) {
                setLive((prev) => prev && prev.assistant !== undefined
                  ? { ...prev, links: [...pendingLinksRef.current] }
                  : prev)
              }
            }

            // Stage C C6 (HA-U7, T23): validated review cards. Untrusted
            // payloads are dropped; live cards degrade until done.
            if (event.type === 'review-card') {
              const card = parseReviewCard(event.card)
              if (card) {
                pendingCardsRef.current.push(card)
                setLive((prev) => prev
                  ? { ...prev, cards: [...pendingCardsRef.current] }
                  : prev)
              }
            }

            if (event.type === 'token' && event.text) {
              streamedAnswer += event.text
              if (!streamingStarted) {
                streamingStarted = true
                setIsStreaming(true)
                setStatusMsg('')
              }
              setLive((prev) => prev
                ? { ...prev, assistant: streamedAnswer, links: [...pendingLinksRef.current], cards: [...pendingCardsRef.current] }
                : prev)
              messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
            }

            if (event.type === 'done') {
              setStatus('done')
              const finalAnswer = streamedAnswer || event.answer || ''
              if (finalAnswer) {
                if (pendingLinksRef.current.length > 0) {
                  setLinksByContent((prev) => ({ ...prev, [finalAnswer]: [...pendingLinksRef.current] }))
                }
                if (pendingCardsRef.current.length > 0) {
                  setCardsByContent((prev) => ({ ...prev, [finalAnswer]: [...pendingCardsRef.current] }))
                }
                addTurn('user', q_)
                addTurn('assistant', finalAnswer)
              }
              setLive(null)
              if (missedActionsRef.current) {
                setError('Tried to apply an edit but the editor is no longer open.')
              }
            }

            if (event.type === 'error') {
              setError(event.error ?? 'Error')
              setStatus('error')
            }
          } catch (parseErr) {
            console.error('[agent-qa] SSE event error', parseErr)
          }
        }
      }
    }).catch((err) => {
      if (err.name === 'AbortError') return
      setStatus('error')
      setError('Connection failed.')
    })

    setQuestion('')
  }

  function handleClear() {
    cancel()
    clearHistory()
    setLive(null)
    setLinksByContent({})
    setCardsByContent({})
    setError('')
    setStatus('idle')
  }

  const showHistory = messages.length > 0

  return (
    <div className="rounded-lg border bg-white p-5">
      {/* Header */}
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h3 className="text-sm font-medium text-foreground">Ask AI</h3>
          <p className="text-sm text-muted-foreground mt-0.5">Ask about your finances or properties</p>
        </div>
        {showHistory && (
          <button
            onClick={handleClear}
            className="min-h-[44px] text-sm text-muted-foreground hover:text-foreground px-2"
            aria-label="Clear chat history"
          >
            Clear
          </button>
        )}
      </div>

      {/* Contextual greeting — ephemeral, not stored in history */}
      {!showHistory && (
        <div className="mb-4">
          <div className="flex justify-start">
            <div className="text-sm font-mono bg-[#1a1a2e] text-[#a8d8a8] rounded-xl rounded-bl-sm px-3 py-2 max-w-[90%] whitespace-pre-wrap leading-relaxed">
              {greetingText}
            </div>
          </div>
        </div>
      )}

      {/* Conversation history */}
      {showHistory && (
        <div className="mb-4 space-y-3 max-h-80 overflow-y-auto">
          {messages.map((m, i) => (
            <div key={i} className={m.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
              <div
                className={
                  m.role === 'user'
                    ? 'text-sm bg-[#3C3489] text-white rounded-xl rounded-br-sm px-3 py-2 max-w-[85%]'
                    : 'text-sm font-mono bg-[#1a1a2e] text-[#a8d8a8] rounded-xl rounded-bl-sm px-3 py-2 max-w-[90%] whitespace-pre-wrap leading-relaxed'
                }
              >
                <span>{m.content}</span>
                {m.links?.map((link, li) => (
                  <div key={li} className="mt-2 pt-2 border-t border-[#a8d8a8]/30">
                    <button
                      onClick={() => router.push(link.route + (link.anchor ?? ''))}
                      className="text-sm font-semibold underline block text-left hover:opacity-80 min-h-[44px]"
                    >
                      {link.label ?? link.route}
                    </button>
                    <p className="text-sm opacity-70 mt-0.5">{link.reason}</p>
                  </div>
                ))}
                {m.cards?.map((card, ci) => (
                  <div key={ci} className="mt-2 pt-2 border-t border-[#a8d8a8]/30">
                    <ReviewCardRenderer card={card} complete={m.cardsComplete ?? false} />
                  </div>
                ))}
              </div>
            </div>
          ))}
          {status === 'running' && !isStreaming && (
            <div className="flex justify-start">
              <div aria-live="polite" className="flex items-center gap-2 text-sm text-muted-foreground bg-muted/30 rounded-xl rounded-bl-sm px-3 py-2">
                <span aria-hidden="true" className="inline-block w-3 h-3 rounded-full border-2 border-[#534AB7] border-t-transparent animate-spin shrink-0" />
                {statusMsg || 'Working…'}
              </div>
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>
      )}

      {/* Input row */}
      <div className="flex gap-2">
        <input
          type="text"
          aria-label="Ask AI about your finances"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && status !== 'running') ask() }}
          placeholder="e.g. What did I spend the most on last month?"
          disabled={status === 'running'}
          className="min-h-[44px] flex-1 text-sm border border-black/15 rounded-lg px-3 py-2 focus:outline-none focus:ring-1 focus:ring-[#534AB7]/30 disabled:opacity-50 disabled:bg-muted/30"
        />
        {status !== 'running' ? (
          <button
            onClick={() => ask()}
            disabled={!question.trim()}
            className="min-h-[44px] text-sm px-4 py-2 rounded-lg bg-[#3C3489] text-[#EEEDFE] hover:bg-[#2d2770] disabled:opacity-40 transition-colors whitespace-nowrap"
            aria-label="Ask AI"
          >
            Ask
          </button>
        ) : (
          <button
            onClick={cancel}
            className="min-h-[44px] text-sm px-4 py-2 rounded-lg border border-black/15 text-muted-foreground hover:text-foreground transition-colors whitespace-nowrap"
            aria-label="Cancel request"
          >
            Cancel
          </button>
        )}
      </div>

      {/* Example questions — only when no history */}
      {!showHistory && status === 'idle' && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {EXAMPLE_QUESTIONS.map((q) => (
            <button
              key={q}
              onClick={() => ask(q)}
              className="min-h-[44px] text-sm text-[#534AB7] border border-[#534AB7]/20 bg-[#EEEDFE]/50 rounded-full px-2.5 py-1 hover:bg-[#EEEDFE] transition-colors"
            >
              {q}
            </button>
          ))}
        </div>
      )}

      {/* Error */}
      {status === 'error' && (
        <div role="alert" className="mt-3 text-sm text-red-600">
          {error}
          <button onClick={() => setStatus('idle')} className="ml-2 min-h-[44px] underline">Try again</button>
        </div>
      )}
    </div>
  )
}
