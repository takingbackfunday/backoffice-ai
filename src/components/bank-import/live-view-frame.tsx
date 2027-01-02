'use client'

import { Button } from '@/components/ui/button'
import { useBankViewer } from './hooks/use-bank-viewer'

export function LiveViewFrame({ sessionId, interactive }: { sessionId: string; interactive: boolean }) {
  const { viewer, reconnect } = useBankViewer(sessionId)
  if (viewer.state === 'loading') {
    return (
      <div role="status" className="flex aspect-[16/10] items-center justify-center rounded-md bg-muted text-sm text-muted-foreground">
        {viewer.attempt === 1 ? 'Connecting to the bank browser…' : `Reconnecting to the bank browser (attempt ${viewer.attempt} of 3)…`}
      </div>
    )
  }
  if (viewer.state === 'error') {
    return (
      <div className="space-y-3 rounded-md border p-4">
        <p role="alert" className="text-sm">{viewer.message}</p>
        <Button type="button" variant="outline" size="sm" onClick={reconnect}>Reconnect viewer</Button>
      </div>
    )
  }
  return (
    <div className="space-y-2">
      {interactive && <p className="text-xs text-muted-foreground">Click inside the window to sign in or complete verification.</p>}
      <div className={`overflow-hidden rounded-md border border-border bg-muted ${interactive ? '' : 'pointer-events-none opacity-80'}`} inert={!interactive}>
        <iframe
          src={viewer.url}
          title="Bank browser"
          allow="autoplay; clipboard-read; clipboard-write"
          tabIndex={interactive ? 0 : -1}
          className="aspect-[16/10] w-full border-0"
        />
      </div>
      <Button type="button" variant="ghost" size="sm" onClick={reconnect}>Reconnect viewer</Button>
    </div>
  )
}
