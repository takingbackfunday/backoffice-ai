'use client'

import { useEffect, useRef } from 'react'
import { usePathname } from 'next/navigation'
import { useAuth } from '@clerk/nextjs'
import { Sparkles } from 'lucide-react'
import { useChatStore } from '@/stores/chat-store'
import { AgentQA } from '@/components/dashboard/agent-qa'

export function ChatOverlay() {
  const pathname = usePathname()
  const { open, hidden, toggle, close } = useChatStore()
  const { isLoaded, userId } = useAuth()
  const clearHistory = useChatStore((s) => s.clearHistory)
  const panelRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  // Clear the chat transcript/session on sign-out and owner switches so no
  // previous owner's context leaks into the next session. Do not clear on the
  // initial Clerk hydration (prev === undefined) so an in-flight conversation
  // isn't wiped if the user interacts before Clerk finishes loading.
  const previousUserIdRef = useRef<string | null | undefined>(undefined)
  useEffect(() => {
    if (!isLoaded) return
    const previous = previousUserIdRef.current
    if (previous !== undefined && previous !== userId) {
      clearHistory()
    }
    previousUserIdRef.current = userId
  }, [isLoaded, userId, clearHistory])

  // Close on Escape + trap Tab focus inside the dialog (HA-U5). Focus
  // returns to the floating trigger on close.
  useEffect(() => {
    if (!open) return
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        close()
        triggerRef.current?.focus()
        return
      }
      if (e.key !== 'Tab') return
      const panel = panelRef.current
      if (!panel) return
      const focusable = panel.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    // Move focus into the dialog on open so keyboard users land in the chat.
    panelRef.current?.querySelector<HTMLElement>('input')?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [open, close])

  if (hidden || pathname.startsWith('/portal') || pathname.startsWith('/apply') || pathname.startsWith('/sign')) return null

  return (
    <>
      {/* Backdrop */}
      {open && (
        <div
          className="fixed inset-0 z-40 bg-black/20 backdrop-blur-[1px]"
          onClick={close}
          aria-hidden="true"
        />
      )}

      {/* Chat panel */}
      {open && (
        <div
          ref={panelRef}
          id="chat-overlay-panel"
          role="dialog"
          aria-modal="true"
          aria-labelledby="chat-overlay-title"
          aria-label="Chat with AI about your finances"
          className="fixed bottom-20 right-3 sm:right-6 z-50 w-[calc(100vw-1.5rem)] sm:w-[380px] rounded-xl border bg-white shadow-2xl shadow-black/10 flex flex-col overflow-hidden animate-in slide-in-from-bottom-4 duration-200"
          style={{ maxHeight: 'calc(100vh - 6rem)' }}
        >
          <div className="flex items-center justify-between px-4 py-3 border-b bg-[#f9f8ff]">
            <div className="flex items-center gap-2">
              <Sparkles className="h-3.5 w-3.5 text-[#3C3489]" aria-hidden="true" />
              <span id="chat-overlay-title" className="text-sm font-medium text-[#1a1a1a]">Chat with AI</span>
            </div>
            <button
              onClick={() => { close(); triggerRef.current?.focus() }}
              className="flex min-h-[44px] min-w-[44px] items-center justify-center text-muted-foreground hover:text-foreground transition-colors text-lg leading-none"
              aria-label="Close chat"
            >
              ×
            </button>
          </div>
          <div className="overflow-y-auto flex-1 p-4">
            <AgentQA />
          </div>
        </div>
      )}

      {/* Floating button — icon only, expands to "chat to ai" on hover */}
      <button
        ref={triggerRef}
        onClick={toggle}
        aria-label={open ? 'Close chat with AI' : 'Chat with AI about your finances'}
        aria-expanded={open}
        aria-controls="chat-overlay-panel"
        className="fixed bottom-6 right-3 sm:right-6 z-50 group flex min-h-[44px] min-w-[44px] items-center gap-0 rounded-full bg-[#3C3489] text-white shadow-lg shadow-[#3C3489]/30 p-2.5 hover:pr-4 transition-all duration-300 overflow-hidden"
      >
        <Sparkles className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="max-w-0 group-hover:max-w-[80px] overflow-hidden whitespace-nowrap transition-all duration-300 ease-out text-sm font-medium">
          <span className="pl-2">chat to ai</span>
        </span>
      </button>
    </>
  )
}
