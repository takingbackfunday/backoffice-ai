'use client'

import { Dialog } from '@base-ui/react/dialog'
import {
  ChartColumn, ChevronDown, LoaderCircle, Menu, PanelLeftClose, PanelLeftOpen,
  SlidersHorizontal, X, type LucideIcon,
} from 'lucide-react'
import Link, { useLinkStatus } from 'next/link'
import { usePathname } from 'next/navigation'
import { useEffect, useId, useLayoutEffect, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { sidebarNavigation, type Destination, type SidebarOptions } from './sidebar-navigation'

export type SidebarClientProps = SidebarOptions

const profileNames = { freelance: 'Freelance', property: 'Property', personal: 'Personal' }
const focus = 'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#534AB7]'
const iconButton = cn('grid size-11 shrink-0 place-items-center rounded-lg text-foreground/70 hover:bg-muted', focus)

function rowClass(collapsed: boolean, active: boolean) {
  return cn(
    'flex min-h-11 w-full items-center rounded-lg text-sm font-medium motion-safe:transition-colors',
    collapsed ? 'justify-center' : 'gap-3 px-3',
    active
      ? 'bg-[#534AB7]/10 font-semibold text-[#44399F] dark:text-violet-300'
      : 'text-foreground/75 hover:bg-muted hover:text-foreground',
    focus,
  )
}

function LinkIcon({ icon: Icon }: { icon: LucideIcon }) {
  const { pending } = useLinkStatus()
  return pending
    ? <LoaderCircle className="size-[18px] motion-safe:animate-spin" aria-hidden />
    : <Icon className="size-[18px] shrink-0" strokeWidth={1.8} aria-hidden />
}

function Disclosure({ label, icon: Icon, active, collapsed, children }: {
  label: string
  icon: LucideIcon
  active: boolean
  collapsed: boolean
  children: ReactNode
}) {
  const id = useId()
  const [open, setOpen] = useState(active)
  return (
    <div>
      <button
        type="button"
        className={rowClass(collapsed, active && !open)}
        aria-label={label}
        title={collapsed ? label : undefined}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <Icon className="size-[18px]" strokeWidth={1.8} aria-hidden />
        {!collapsed && (
          <>
            {label}
            <ChevronDown aria-hidden className={cn('ml-auto size-4 motion-safe:transition-transform', open && 'rotate-180')} />
          </>
        )}
      </button>
      <div id={id} hidden={!open} className={cn(!collapsed && 'ml-5 border-l pl-2')}>
        {open && children}
      </div>
    </div>
  )
}

function Navigation({ options, pathname, collapsed, control, onNavigate }: {
  options: SidebarOptions
  pathname: string
  collapsed: boolean
  control: ReactNode
  onNavigate?: () => void
}) {
  const { primary, finances, organize, reports, footer, activeHref } = sidebarNavigation(options, pathname)
  const isActive = (item: Destination) => item.href === activeHref
  const organizing = organize.some(isActive)
  const reporting = reports.some(isActive)

  function links(items: Destination[]) {
    return items.map(item => (
      <Link
        key={item.href}
        href={item.href}
        onNavigate={onNavigate}
        aria-label={item.label}
        aria-current={isActive(item) ? 'page' : undefined}
        title={collapsed ? item.label : undefined}
        data-testid={`nav-${item.label.toLowerCase().replace(/\s+/g, '-')}`}
        className={rowClass(collapsed, isActive(item))}
      >
        <LinkIcon icon={item.icon} />
        {!collapsed && item.label}
      </Link>
    ))
  }

  return (
    <nav
      aria-label="Main navigation"
      data-testid="sidebar"
      className="flex h-full flex-col bg-background md:bg-sidebar md:shadow-[inset_-13px_0_18px_-15px_rgba(27,24,56,0.31),inset_-3px_0_5px_-4px_rgba(27,24,56,0.21)]"
    >
      <div className={cn('flex min-h-20 shrink-0 items-center', collapsed ? 'justify-center' : 'justify-between pl-5 pr-2')}>
        {!collapsed && (
          <div>
            <div className="text-base font-bold tracking-tight">Backoffice AI</div>
            <div className="text-xs text-foreground/65">
              {options.businessType ? profileNames[options.businessType] : 'Financial management'}
            </div>
          </div>
        )}
        {control}
      </div>
      <div className={cn('flex flex-1 flex-col overflow-y-auto overscroll-contain pb-3', collapsed ? 'px-1.5' : 'px-2')}>
        {links(primary)}
        <div className="my-3 border-t pt-3">
          {!collapsed && <div className="mb-1 px-3 text-xs font-semibold text-foreground/60">My finances</div>}
          {links(finances)}
        </div>
        <div className="mb-3 border-t pt-3">
          <Disclosure key={`organize:${organizing}`} label="Organize" icon={SlidersHorizontal}
            collapsed={collapsed} active={organizing}>
            {links(organize)}
          </Disclosure>
          <Disclosure key={`reports:${reporting}`} label="Reports & tax" icon={ChartColumn}
            collapsed={collapsed} active={reporting}>
            {links(reports)}
          </Disclosure>
        </div>
        <div className="mt-auto border-t pt-3">{links(footer)}</div>
      </div>
    </nav>
  )
}

function MobileSidebar({ options, pathname }: { options: SidebarOptions; pathname: string }) {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const desktop = window.matchMedia('(min-width: 48rem)')
    const close = () => setOpen(false)
    desktop.addEventListener('change', close)
    return () => desktop.removeEventListener('change', close)
  }, [open])

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger aria-label="Open navigation" className={cn(iconButton, 'fixed left-1.5 top-1.5 z-30 md:hidden')}>
        <Menu className="size-5" aria-hidden />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-60 bg-black/35" />
        <Dialog.Popup className="fixed inset-y-0 left-0 z-60 w-72 max-w-[90vw] shadow-lg">
          <Dialog.Title className="sr-only">Backoffice AI navigation</Dialog.Title>
          <Navigation
            options={options}
            pathname={pathname}
            collapsed={false}
            onNavigate={() => setOpen(false)}
            control={<Dialog.Close aria-label="Close navigation" className={iconButton}><X className="size-5" aria-hidden /></Dialog.Close>}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

export function SidebarClient(options: SidebarClientProps) {
  const pathname = usePathname() ?? ''
  const [collapsed, setCollapsed] = useState(false)
  useLayoutEffect(() => {
    try {
      // Read after hydration so the first render matches the server.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCollapsed(localStorage.getItem('sidebar-collapsed') === 'true')
    } catch { /* Storage may be unavailable in a private browsing context. */ }
  }, [])

  function toggle() {
    setCollapsed(!collapsed)
    try {
      localStorage.setItem('sidebar-collapsed', String(!collapsed))
    } catch { /* Keep the current in-memory preference. */ }
  }

  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar'
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose
  return (
    <>
      <div className={cn('sticky top-0 hidden h-dvh shrink-0 border-r md:block', collapsed ? 'w-14' : 'w-56')}>
        <Navigation
          options={options}
          pathname={pathname}
          collapsed={collapsed}
          control={
            <button type="button" className={iconButton} aria-label={label} title={label} onClick={toggle}>
              <ToggleIcon aria-hidden className="size-[18px]" />
            </button>
          }
        />
      </div>
      <MobileSidebar options={options} pathname={pathname} />
    </>
  )
}
