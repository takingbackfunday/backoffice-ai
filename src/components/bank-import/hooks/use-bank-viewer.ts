'use client'

import { useEffect, useState } from 'react'
import { embeddableLiveViewUrl } from '@/lib/bank-import/live-view-url'

type Viewer =
  | { state: 'loading'; attempt: number }
  | { state: 'ready'; url: string }
  | { state: 'error'; message: string }

const retryDelays = [750, 1500]

// Never display response bodies, provider URLs or raw fetch errors. A viewer
// reconnect only re-reads the current session; it cannot start a bank job.
async function loadViewer(id: string, signal: AbortSignal): Promise<Viewer> {
  const response = await fetch(`/api/bank-import/sessions/${encodeURIComponent(id)}/live-view`, {
    signal, cache: 'no-store', redirect: 'error',
  })
  if (response.status === 401 || response.status === 403) {
    return { state: 'error', message: 'Sign in to Backoffice again, then reopen this import from Upload.' }
  }
  if (response.status === 404) {
    return { state: 'error', message: 'This import is unavailable. Check your Backoffice account and reopen the import from Upload.' }
  }
  if (response.status === 409) {
    const code = (await response.json()).meta?.code
    if (code === 'VIEWER_UNSUPPORTED') {
      return { state: 'error', message: 'The bank browser did not provide a supported viewer. Cancel this import and upload a CSV manually.' }
    }
    if (code === 'VIEWER_UNREADABLE') {
      return { state: 'error', message: 'Backoffice could not open the secure viewer link. Cancel this import and upload a CSV manually.' }
    }
  }
  if (!response.ok) throw new Error('Viewer unavailable')
  const body = await response.json()
  const url = typeof body.data?.url === 'string' && !body.error && embeddableLiveViewUrl(body.data.url)
  if (!url) throw new Error('Invalid viewer response')
  return { state: 'ready', url }
}

/** Mounted only for the keyed, live session. No viewer credentials survive unmount. */
export function useBankViewer(id: string) {
  const [viewer, setViewer] = useState<Viewer>({ state: 'loading', attempt: 1 })
  const [generation, setGeneration] = useState(0)

  useEffect(() => {
    let disposed = false
    let retry: ReturnType<typeof setTimeout> | undefined
    let active: AbortController | undefined

    async function connect(attempt: number) {
      const controller = new AbortController()
      active = controller
      const timeout = setTimeout(() => controller.abort(), 7_000)
      try {
        const result = await loadViewer(id, controller.signal)
        if (!disposed) setViewer(result)
      } catch {
        if (disposed) return
        const delay = retryDelays[attempt - 1]
        if (delay !== undefined) {
          setViewer({ state: 'loading', attempt: attempt + 1 })
          retry = setTimeout(() => void connect(attempt + 1), delay)
        } else {
          setViewer({ state: 'error', message: 'Could not connect to the bank browser. Reconnect to this import without starting another fetch.' })
        }
      } finally {
        clearTimeout(timeout)
      }
    }

    void connect(1)
    return () => {
      disposed = true
      clearTimeout(retry)
      active?.abort()
    }
  }, [id, generation])

  function reconnect() {
    setViewer({ state: 'loading', attempt: 1 })
    setGeneration(value => value + 1)
  }

  return { viewer, reconnect }
}
