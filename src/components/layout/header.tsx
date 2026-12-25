import { UserButton } from '@clerk/nextjs'
import { CurrencyPicker } from './currency-picker'

interface HeaderProps {
  title?: string
  children?: React.ReactNode
}

export function Header({ title, children }: HeaderProps) {
  return (
    <header
      className="flex h-14 items-center justify-between gap-2 border-b bg-background pl-14 pr-3 max-md:sticky max-md:left-0 max-md:top-0 max-md:z-20 max-md:w-screen md:gap-3 md:px-6"
      data-testid="page-header"
    >
      <div className="min-w-0 flex-1">
        {children ?? (title ? <h1 className="line-clamp-2 text-sm font-semibold md:text-base">{title}</h1> : null)}
      </div>
      <div className="flex shrink-0 items-center gap-2 md:gap-3">
        <CurrencyPicker />
        <UserButton />
      </div>
    </header>
  )
}
