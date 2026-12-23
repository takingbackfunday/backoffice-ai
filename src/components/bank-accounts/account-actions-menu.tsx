'use client'

import { useEffect, useRef, useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { PortalDropdown } from '@/components/ui/portal-dropdown'
import { useOutsideClick } from '@/hooks/use-outside-click'
import type { AccountData } from './bank-accounts-client'

const itemClass = 'flex w-full items-center text-left text-sm px-3 py-2 min-h-[44px] rounded hover:bg-muted/50'

interface Props {
  account: AccountData
  onRename: (account: AccountData) => void
  onArchive: (account: AccountData) => void
  onRestore: (account: AccountData) => void
  onDelete: (account: AccountData) => void
}

/** One accessible "…" menu per account row (pattern from monitors-panel). */
export function AccountActionsMenu({ account, onRename, onArchive, onRestore, onDelete }: Props) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const archived = account.archivedAt !== null

  useOutsideClick(triggerRef, () => setOpen(false), { enabled: open, ignoreSelector: '[data-portal-dropdown]' })

  useEffect(() => {
    if (!open) return
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open])

  function choose(action: () => void) {
    setOpen(false)
    action()
  }

  const label = `Actions for ${account.name} at ${account.institution.name}`

  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        className="rounded-md border px-2 min-h-[44px] min-w-[44px] text-sm hover:bg-muted/50"
        onClick={() => setOpen((v) => !v)}
      >
        <MoreHorizontal className="w-4 h-4" aria-hidden />
      </button>
      <PortalDropdown anchorRef={triggerRef} open={open} align="right" className="min-w-48 rounded-md border bg-background shadow-lg p-1 z-50">
        <div role="menu" aria-label={label} className="flex flex-col">
          {archived && (
            <a role="menuitem" className={itemClass} href={`/transactions?accountId=${account.id}`}>
              View transactions
            </a>
          )}
          {!archived && (
            <button type="button" role="menuitem" className={itemClass} onClick={() => choose(() => onRename(account))}>
              Rename
            </button>
          )}
          {!archived && (
            <button type="button" role="menuitem" className={itemClass} onClick={() => choose(() => onArchive(account))}>
              Archive
            </button>
          )}
          {archived && (
            <button type="button" role="menuitem" className={itemClass} onClick={() => choose(() => onRestore(account))}>
              Restore
            </button>
          )}
          <button type="button" role="menuitem" className={`${itemClass} text-red-600`} onClick={() => choose(() => onDelete(account))}>
            Delete account…
          </button>
        </div>
      </PortalDropdown>
    </div>
  )
}
