import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

interface MockChatState {
  open: boolean
  hidden: boolean
  pendingMessage: string | null
  turns: { role: 'user' | 'assistant'; content: string; timestamp: number }[]
  sessionId: string
  toggle: () => void
  close: () => void
  hide: () => void
  show: () => void
  openWithMessage: (m: string) => void
  clearPendingMessage: () => void
  addTurn: (role: 'user' | 'assistant', content: string) => void
  clearHistory: () => void
}

const chat = vi.hoisted(() => ({
  state: {} as MockChatState,
}))

vi.mock('@/stores/chat-store', () => {
  const hook = (selector?: (s: MockChatState) => unknown) => (selector ? selector(chat.state) : chat.state)
  ;(hook as unknown as { getState: () => MockChatState }).getState = () => chat.state
  return { useChatStore: hook }
})

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}))
vi.mock('@clerk/nextjs', () => ({
  useAuth: () => ({ isLoaded: true, userId: 'owner-1' }),
}))
vi.mock('@/lib/agent/site-capabilities-loader', () => ({
  findCapability: () => ({ title: 'Dashboard', jobsToBeDone: ['Review finances'] }),
}))

import { AgentQA } from '@/components/dashboard/agent-qa'
import { ChatOverlay } from '@/components/chat/chat-overlay'

function baseState(overrides: Partial<MockChatState> = {}): MockChatState {
  return {
    open: true,
    hidden: false,
    pendingMessage: null,
    turns: [],
    sessionId: 's1',
    toggle: vi.fn(),
    close: vi.fn(),
    hide: vi.fn(),
    show: vi.fn(),
    openWithMessage: vi.fn(),
    clearPendingMessage: vi.fn(),
    addTurn: vi.fn(),
    clearHistory: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  chat.state = baseState()
})

describe('ChatOverlay mobile layout and visibility (T13)', () => {
  it('uses a 375px-safe width and responsive right offset', () => {
    const html = renderToStaticMarkup(<ChatOverlay />)
    expect(html).toContain('w-[calc(100vw-1.5rem)]')
    expect(html).toContain('sm:w-[380px]')
    expect(html).toContain('right-3')
    expect(html).toContain('sm:right-6')
  })

  it('respects hidden state from the chat store', () => {
    chat.state = baseState({ hidden: true })
    expect(renderToStaticMarkup(<ChatOverlay />)).toBe('')
  })
})

describe('AgentQA transcript hydration from chat store turns (T13)', () => {
  it('renders the exact stored turns on (re)mount and uses text-sm reply body', () => {
    chat.state = baseState({
      turns: [
        { role: 'user', content: 'Unique question from store', timestamp: 1 },
        { role: 'assistant', content: 'Unique answer from store', timestamp: 2 },
      ],
    })
    const html = renderToStaticMarkup(<AgentQA />)
    expect(html).toContain('Unique question from store')
    expect(html).toContain('Unique answer from store')
    expect(html).toContain('text-sm font-mono')
    expect(html).not.toContain('text-[11px] font-mono')

    // Simulate close/reopen: a fresh mount still renders the same turns.
    const reopened = renderToStaticMarkup(<AgentQA />)
    expect(reopened).toContain('Unique question from store')
    expect(reopened).toContain('Unique answer from store')
  })

  it('shows no prior history when turns are empty (Clear/sign-out)', () => {
    chat.state = baseState({ turns: [] })
    const html = renderToStaticMarkup(<AgentQA />)
    expect(html).not.toContain('Old owner secret')
    expect(html).toContain('Ask AI')
  })
})
