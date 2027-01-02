'use client'

import { useEffect, useRef, useState } from 'react'
import { BANK_IMPORT_STATUSES, TERMINAL_STATUSES, type BankImportStatusValue, type BankImportCommandType } from '@/lib/bank-import/status'
import { statusCopy } from '@/lib/bank-import/status-copy'

export interface SessionSnapshot {
  id: string
  status: BankImportStatusValue
  needsUserReason: string | null
  bankKey: string
  bankName: string
  accountId: string
  accountName: string
  dateFrom: string
  dateTo: string
  errorCode: string | null
  errorMessage: string | null
  hasLiveView: boolean
  artifacts: { id: string; filename: string; mimeType: string; sizeBytes: number; purged: boolean }[]
  createdAt: string
  startedAt: string | null
  capturedAt: string | null
  updatedAt: string
}

export interface SessionEvent {
  id: number
  type: string
  message: string
  data: Record<string, unknown>
  createdAt: string
}

export function useBankImportSession(id: string) {
  const [sessionState, setSessionState] = useState<{
    id: string
    snapshot: SessionSnapshot | null
    events: SessionEvent[]
    error: string | null
  }>(() => ({ id, snapshot: null, events: [], error: null }))
  const [now, setNow] = useState(0)
  const lastAttentionKey = useRef('')
  const current = sessionState.id === id ? sessionState : { id, snapshot: null, events: [], error: null }
  const snapshot = current.snapshot
  const events = current.events
  const error = current.error
  const queuedForMs = snapshot?.status === 'QUEUED'
    ? Math.max(0, now - new Date(snapshot.createdAt).getTime())
    : 0

  useEffect(() => {
    let cancelled = false
    const seen = new Set<number>()
    const baseUrl = `/api/bank-import/sessions/${encodeURIComponent(id)}`
    const eventSource = new EventSource(`${baseUrl}/events`)
    let latest: SessionSnapshot | null = null
    let fallback: ReturnType<typeof setTimeout>
    let pending: AbortController | undefined

    function scheduleRefresh() {
      clearTimeout(fallback)
      fallback = setTimeout(refresh, 10_000)
    }

    // Both transports carry the server's ISO timestamp. Late responses must
    // neither undo a newer transition nor interrupt the fallback timer.
    function accept(next: SessionSnapshot, source: 'stream' | 'refresh') {
      if (!next || next.id !== id || !BANK_IMPORT_STATUSES.includes(next.status)
          || typeof next.updatedAt !== 'string') throw new Error('Invalid session update')
      if (cancelled) return
      if (latest && next.updatedAt < latest.updatedAt) {
        if (source === 'refresh') scheduleRefresh()
        return
      }
      if (source === 'stream') {
        pending?.abort()
        pending = undefined
      }
      latest = next
      setSessionState(previous => ({
        id, snapshot: next, events: previous.id === id ? previous.events : [], error: null,
      }))
      if (TERMINAL_STATUSES.has(next.status) || next.status === 'CAPTURED') {
        cancelled = true
        clearTimeout(fallback)
        eventSource.close()
      } else {
        scheduleRefresh()
      }
    }

    async function refresh() {
      if (cancelled) return
      const controller = new AbortController()
      pending = controller
      const timeout = setTimeout(() => controller.abort(), 8_000)
      try {
        const response = await fetch(baseUrl, { signal: controller.signal, cache: 'no-store', redirect: 'manual' })
        if (cancelled || pending !== controller) return
        if (response.type === 'opaqueredirect' || [401, 403, 404].includes(response.status)) {
          cancelled = true
          eventSource.close()
          setSessionState({
            id, snapshot: null, events: [],
            error: 'This import is unavailable. Check your Backoffice sign-in and reopen the import from Upload.',
          })
          return
        }
        if (!response.ok) throw new Error('Session unavailable')
        const body = await response.json()
        if (pending === controller) accept(body.data, 'refresh')
      } catch {
        if (cancelled || pending !== controller) return
        setSessionState(previous => ({
          id, snapshot: latest, events: previous.id === id ? previous.events : [],
          error: 'Could not refresh the import status. Retrying…',
        }))
        scheduleRefresh()
      } finally {
        clearTimeout(timeout)
        if (pending === controller) pending = undefined
      }
    }

    eventSource.onmessage = (message) => {
      if (cancelled) return
      try {
        const payload = JSON.parse(message.data) as { type: string; event?: SessionEvent; session?: SessionSnapshot }
        if (payload.type === 'end') {
          eventSource.close()
        } else if (payload.type === 'event' && payload.event && !seen.has(payload.event.id)) {
          seen.add(payload.event.id)
          setSessionState((previous) => {
            const base = previous.id === id ? previous : { id, snapshot: null, events: [], error: null }
            return { ...base, events: [...base.events, payload.event!] }
          })
        } else if (payload.type === 'snapshot' && payload.session) {
          accept(payload.session, 'stream')
        }
      } catch {
        setSessionState((previous) => {
          const base = previous.id === id ? previous : { id, snapshot: null, events: [], error: null }
          return { ...base, error: 'Could not read the import session update.' }
        })
      }
    }
    eventSource.onerror = () => {
      if (!cancelled && eventSource.readyState === EventSource.CLOSED) {
        setSessionState((previous) => {
          const base = previous.id === id ? previous : { id, snapshot: null, events: [], error: null }
          return { ...base, error: 'Live updates disconnected. Checking the import status periodically.' }
        })
      }
    }
    void refresh()
    return () => {
      cancelled = true
      clearTimeout(fallback)
      pending?.abort()
      eventSource.close()
    }
  }, [id])

  useEffect(() => {
    if (snapshot?.status !== 'QUEUED') return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [snapshot?.status, snapshot?.createdAt])

  const attentionStatus = snapshot?.status
  const attentionReason = snapshot?.needsUserReason
  const attentionBank = snapshot?.bankName
  const attentionError = snapshot?.errorMessage
  useEffect(() => {
    if (!attentionStatus || !['AWAITING_LOGIN', 'NEEDS_USER'].includes(attentionStatus)) {
      lastAttentionKey.current = ''
      return
    }
    const attentionKey = `${attentionStatus}:${attentionReason ?? ''}`
    if (attentionKey === lastAttentionKey.current) return
    lastAttentionKey.current = attentionKey
    if (!document.hidden) return
    const originalTitle = document.title
    let flash = false
    const timer = setInterval(() => {
      flash = !flash
      document.title = flash ? '(!) Action needed — Backoffice' : originalTitle
    }, 1000)
    const onVisibility = () => { if (!document.hidden) document.title = originalTitle }
    document.addEventListener('visibilitychange', onVisibility)
    if ('Notification' in window && Notification.permission === 'granted') {
      const copy = statusCopy({
        status: attentionStatus,
        needsUserReason: attentionReason ?? null,
        bankName: attentionBank ?? 'your bank',
        queuedForMs: 0,
        errorMessage: attentionError ?? null,
      })
      new Notification('Your bank needs you', { body: copy.title })
    }
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      document.title = originalTitle
    }
  }, [attentionStatus, attentionReason, attentionBank, attentionError])

  async function send(type: BankImportCommandType): Promise<void> {
    const response = await fetch(`/api/bank-import/sessions/${encodeURIComponent(id)}/commands`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type }),
    })
    const json = await response.json()
    if (!response.ok || json.error) throw new Error(json.error ?? 'Could not send the instruction.')
  }

  return { snapshot, events, error, queuedForMs, send }
}
