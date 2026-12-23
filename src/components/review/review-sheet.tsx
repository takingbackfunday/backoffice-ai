'use client'

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'

export function ReviewSheet({ title, description, onClose, children, footer }: {
  title: string
  description?: string
  onClose: () => void
  children: React.ReactNode
  footer?: React.ReactNode
}) {
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent
        // Only the body scrolls at normal heights; the footer is a fixed flex
        // row below it, never sticky inside the body's scroll area.
        // (Previously the whole sheet scrolled and the sticky footer stopped
        // at the container's bottom padding, so entries scrolled visibly in
        // the strip beneath it.) The body has a min-height floor and the sheet
        // itself can scroll vertically: at normal heights the body flexes to
        // fill the sheet exactly, so the sheet never scrolls and nothing
        // shows below the footer; on very short viewports (e.g. 200% zoom),
        // where header + footer alone exceed the height, the sheet scrolls as
        // a whole so the footer's last row stays reachable instead of being
        // clipped. Structural styles are inline so the layout holds even
        // where Tailwind is not loaded.
        style={{ display: 'flex', flexDirection: 'column', overflowX: 'hidden', overflowY: 'auto' }}
        className="left-auto right-0 top-0 flex h-dvh max-h-dvh w-full max-w-lg translate-x-0 translate-y-0 flex-col overflow-y-auto overflow-x-hidden rounded-none border-l bg-background p-0 text-sm shadow-lg"
      >
        <div style={{ flexShrink: 0 }} className="min-w-0 shrink-0 space-y-1 pl-4 pr-10 pt-4 sm:pl-6 sm:pt-6">
          <DialogTitle tabIndex={-1} data-review-sheet-title className="text-lg font-semibold leading-tight outline-none">{title}</DialogTitle>
          {description && <DialogDescription className="text-sm">{description}</DialogDescription>}
        </div>
        <div
          style={{ flex: '1 1 auto', minHeight: '6rem', overflowY: 'auto' }}
          className="min-h-24 min-w-0 flex-1 space-y-4 overflow-y-auto px-4 py-3 text-sm [overflow-wrap:anywhere] sm:px-6"
        >
          {children}
        </div>
        {footer && (
          <div
            style={{ flexShrink: 0, paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}
            className="z-10 flex shrink-0 flex-wrap justify-end gap-2 border-t bg-background px-4 pt-3 sm:px-6 [&>*]:max-w-full"
          >
            {footer}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
