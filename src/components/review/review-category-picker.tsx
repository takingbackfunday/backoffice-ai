'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { PortalDropdown } from '@/components/ui/portal-dropdown'
import { usePortalOutsideClick } from '@/hooks/use-portal-outside-click'
import { field } from './styles'

export function ReviewCategoryPicker({ categories, value, onChange, disabled = false }: {
  categories: { id: string; name: string }[]
  value: string
  onChange: (id: string) => void
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const anchorRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const selected = categories.find(c => c.id === value)
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase()
    return term ? categories.filter(c => c.name.toLowerCase().includes(term)) : categories
  }, [categories, query])

  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [open])
  usePortalOutsideClick(anchorRef, () => { setOpen(false); buttonRef.current?.focus() }, { enabled: open })

  function close(refocus = true) {
    setOpen(false)
    if (refocus) buttonRef.current?.focus()
  }
  function choose(id: string) {
    onChange(id)
    close()
  }
  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      close()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive(i => Math.min(i + 1, Math.max(0, filtered.length - 1)))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive(i => Math.max(i - 1, 0))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const picked = filtered[active]
      if (picked) choose(picked.id)
    }
  }

  return (
    <div ref={anchorRef} className="relative min-w-0">
      <button ref={buttonRef} type="button" className={`${field} flex items-center justify-between text-left`} disabled={disabled}
        aria-haspopup="listbox" aria-expanded={open}
        onClick={() => {
          if (open) close()
          else { setQuery(''); setActive(0); setOpen(true) }
        }}>
        <span className={`min-w-0 truncate ${selected ? '' : 'text-muted-foreground'}`}>{selected?.name ?? 'Choose a category'}</span>
        <span aria-hidden="true" className="ml-2 text-muted-foreground">▾</span>
      </button>
      <PortalDropdown anchorRef={anchorRef} open={open} widthFromAnchor className="z-[60]">
        <div className="overflow-hidden rounded-lg border bg-background text-sm shadow-lg">
          <input ref={inputRef} autoFocus className="min-h-11 w-full border-b bg-background px-3 text-sm outline-none"
            placeholder="Search categories…" aria-label="Search categories" autoComplete="off"
            value={query} onChange={event => { setQuery(event.target.value); setActive(0) }} onKeyDown={onKeyDown} />
          <ul role="listbox" aria-label="Categories" className="max-h-60 overflow-y-auto">
            {filtered.map((category, index) => (
              <li key={category.id} role="option" aria-selected={category.id === value}>
                <button type="button" tabIndex={-1}
                  className={`flex min-h-11 w-full items-center px-3 text-left text-sm ${index === active ? 'bg-muted' : 'hover:bg-muted/60'}`}
                  onMouseDown={event => event.preventDefault()} onClick={() => choose(category.id)}>
                  {category.name}
                </button>
              </li>
            ))}
            {filtered.length === 0 && <li className="px-3 py-2 text-muted-foreground">No matching categories.</li>}
          </ul>
        </div>
      </PortalDropdown>
    </div>
  )
}
