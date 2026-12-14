import { beforeEach, describe, expect, it } from 'vitest'
import { useChatStore } from '@/stores/chat-store'

beforeEach(() => {
  useChatStore.setState({
    open: false,
    hidden: false,
    pendingMessage: null,
    turns: [],
    sessionId: 'initial-session',
  })
})

describe('chat store transcript lifecycle (T13)', () => {
  it('clearHistory resets turns, session id and pending prompt (no cross-owner leak)', () => {
    useChatStore.getState().addTurn('user', 'First owner question')
    useChatStore.getState().addTurn('assistant', 'First owner answer')
    useChatStore.getState().openWithMessage('pending')
    const sessionBefore = useChatStore.getState().sessionId

    useChatStore.getState().clearHistory()
    const s = useChatStore.getState()
    expect(s.turns).toEqual([])
    expect(s.pendingMessage).toBeNull()
    expect(s.sessionId).not.toBe(sessionBefore)
  })

  it('keeps only the last MAX_TURNS pairs so visible/sent turns stay bounded', () => {
    for (let i = 0; i < 8; i++) {
      useChatStore.getState().addTurn('user', `q${i}`)
      useChatStore.getState().addTurn('assistant', `a${i}`)
    }
    const turns = useChatStore.getState().turns
    expect(turns).toHaveLength(10)
    expect(turns[0].content).toBe('q3')
    expect(turns[turns.length - 1].content).toBe('a7')
  })
})
