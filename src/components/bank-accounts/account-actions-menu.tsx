'use client'

import { useEffect, useRef, useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { PortalDropdown } from '@/components/ui/portal-dropdown'
import { useOutsideClick } from '@/hooks/use-outside-click'
import { accountRef } from './account-ref'
import type { AccountData } from './bank-accounts-client'

const itemClass = 'flex w-full items-center text-left text-sm px-3 py-2 min-h-[44px] rounded hover:bg-muted/50'

interface Props {
  account: AccountData
  onRename: (account: AccountData) => void
  onArchive: (account: AccountData) => void
  onRestore: (account: AccountData) => void
  onDelete: (account: AccountData) => void
}

/** One accessible "…" menu per row: click or ArrowDown opens, arrows/Home/End move, Escape closes + refocuses. */
export function AccountActionsMenu({ account, onRename, onArchive, onRestore, onDelete }: Props) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const archived = account.archivedAt !== null
  const label = `Actions for ${account.name} (${accountRef(account.id)}) at ${account.institution.name}`

  useOutsideClick(triggerRef, () => setOpen(false), { enabled: open, ignoreSelector: '[data-portal-dropdown]' })

  useEffect(() => {
    if (!open) return
    // PortalDropdown mounts its children once the anchor rect lands, a frame or two later — retry until focusable.
    let raf = 0
    let tries = 0
    const attempt = () => {
      const el = menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')
      if (el) el.focus()
      else if (++tries < 30) raf = requestAnimationFrame(attempt)
    }
    raf = requestAnimationFrame(attempt)
    return () => cancelAnimationFrame(raf)
  }, [open])

  function close(refocus = false) {
    setOpen(false)
    if (refocus) triggerRef.current?.focus()
  }

  function choose(action: () => void) {
    setOpen(false)
    action()
  }

  function onMenuKeyDown(event: React.KeyboardEvent) {
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
    if (!items.length) return
    const index = items.indexOf(document.activeElement as HTMLElement)
    const focus = (next: number) => items[((next % items.length) + items.length) % items.length]?.focus()
    if (event.key === 'ArrowDown') { event.preventDefault(); focus(index + 1) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); focus(index - 1) }
    else if (event.key === 'Home') { event.preventDefault(); focus(0) }
    else if (event.key === 'End') { event.preventDefault(); focus(items.length - 1) }
    else if (event.key === 'Escape') { event.preventDefault(); close(true) }
    else if (event.key === 'Tab') setOpen(false)
  }

  const item = (text: string, action: () => void, destructive = false) => (
    <button key={text} type="button" role="menuitem" className={`${itemClass}${destructive ? ' text-red-600' : ''}`} onClick={() => choose(action)}>
      {text}
    </button>
  )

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
        onKeyDown={(event) => { if (event.key === 'ArrowDown' && !open) { event.preventDefault(); setOpen(true) } }}
      >
        <MoreHorizontal className="w-4 h-4" aria-hidden />
      </button>
      <PortalDropdown anchorRef={triggerRef} open={open} align="right" className="min-w-48 rounded-md border bg-background shadow-lg p-1 z-50">
        <div ref={menuRef} role="menu" aria-label={label} className="flex flex-col" onKeyDown={onMenuKeyDown}>
          {archived && (
            <a role="menuitem" className={itemClass} href={`/transactions?accountId=${account.id}`} onClick={() => setOpen(false)}>
              View transactions
            </a>
          )}
          {!archived && item('Rename', () => onRename(account))}
          {!archived && item('Archive', () => onArchive(account))}
          {archived && item('Restore', () => onRestore(account))}
          {item('Delete account…', () => onDelete(account), true)}
        </div>
      </PortalDropdown>
    </div>
  )
}
