import Link from 'next/link'
import { ChevronLeft, ChevronRight } from 'lucide-react'

export interface BreadcrumbItem {
  label: string
  href?: string
}

interface PageBreadcrumbProps {
  items: BreadcrumbItem[]
}

export function PageBreadcrumb({ items }: PageBreadcrumbProps) {
  if (items.length === 0) return null
  const parent = items.at(-2)

  return (
    <nav aria-label="Breadcrumb" className="flex items-center gap-1 md:overflow-x-auto md:whitespace-nowrap">
      {parent?.href && (
        <Link href={parent.href} aria-label={`Back to ${parent.label}`} className="grid size-11 shrink-0 place-items-center md:hidden">
          <ChevronLeft aria-hidden className="size-4" />
        </Link>
      )}
      {items.map((item, i) => {
        const isLast = i === items.length - 1
        return (
          <span key={i} className="flex min-w-0 items-center gap-1 max-md:not-last:hidden md:shrink-0">
            {i > 0 && (
              <ChevronRight aria-hidden className="hidden size-3 shrink-0 text-muted-foreground/50 md:block" />
            )}
            {isLast || !item.href ? (
              <span className={isLast ? 'text-xs font-medium text-foreground max-md:line-clamp-2 max-md:break-words' : 'text-xs text-muted-foreground'}>
                {item.label}
              </span>
            ) : (
              <Link
                href={item.href}
                className="text-xs text-muted-foreground hover:text-foreground transition-colors"
              >
                {item.label}
              </Link>
            )}
          </span>
        )
      })}
    </nav>
  )
}
