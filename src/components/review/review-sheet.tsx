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
      <DialogContent className="left-auto right-0 top-0 flex h-dvh max-h-dvh w-full max-w-lg translate-x-0 translate-y-0 flex-col gap-3 overflow-y-auto rounded-none border-l bg-background p-4 text-sm shadow-lg sm:p-6">
        <div className="min-w-0 space-y-1 pr-8">
          <DialogTitle className="text-lg font-semibold leading-tight">{title}</DialogTitle>
          {description && <DialogDescription className="text-sm">{description}</DialogDescription>}
        </div>
        <div className="min-w-0 space-y-4 text-sm [overflow-wrap:anywhere]">{children}</div>
        {footer && <div className="mt-auto flex flex-wrap justify-end gap-2 border-t pt-3">{footer}</div>}
      </DialogContent>
    </Dialog>
  )
}
