import type { ReactNode } from 'react'
import type { PnlCategoryLine, PnlGroupLine } from '@/lib/financial-statements/types'
import { formatCents } from './fmt'

export type ExpenseDetails = {
  context: string
  categories: {
    groupId: string
    categoryId: string | null
    categoryName: string | null
    amountCents: number
    lines: {
      date: string
      contributionCents: number
      bankAmountCents: number | null
      description: string | null
      payee: string | null
      state: 'available' | 'withheld' | 'unavailable'
      links: { label: string; href: string }[]
      note?: string
    }[]
  }[]
}

type DetailCategory = ExpenseDetails['categories'][number]

/**
 * Exact identity only: category ID when present, otherwise exact legacy name
 * (and a null categoryId on both sides) within the same group. Never fall back
 * from an unmatched categoryId to its name.
 */
export function matchExpenseDetailCategory(
  group: Pick<PnlGroupLine, 'groupId'>,
  category: PnlCategoryLine,
  expenseDetails: ExpenseDetails,
): { entry: DetailCategory | null; failure: 'missing' | 'ambiguous' | 'mismatch' | null; isLegacyLabel: boolean } {
  const isLegacyLabel = category.categoryId === null && category.categoryName !== null
  const candidates = expenseDetails.categories.filter(entry => {
    if (entry.groupId !== group.groupId) return false
    if (category.categoryId !== null) return entry.categoryId === category.categoryId
    return entry.categoryId === null && entry.categoryName === category.categoryName
  })
  if (candidates.length === 0) return { entry: null, failure: 'missing', isLegacyLabel }
  if (candidates.length > 1) return { entry: null, failure: 'ambiguous', isLegacyLabel }
  const entry = candidates[0]
  const sum = entry.lines.reduce((total, line) => total + line.contributionCents, 0)
  if (!Number.isSafeInteger(sum) || sum !== entry.amountCents || entry.amountCents !== category.amountCents) {
    return { entry: null, failure: 'mismatch', isLegacyLabel }
  }
  return { entry, failure: null, isLegacyLabel }
}

/** Drill-down panel for one selected operating-expense category. */
export function ExpenseDetail({
  group,
  category,
  expenseDetails,
  currency,
  basis,
  id,
  headingId,
}: {
  group: PnlGroupLine
  category: PnlCategoryLine
  expenseDetails: ExpenseDetails
  currency: string
  basis: string
  id?: string
  headingId?: string
}) {
  const { entry, failure, isLegacyLabel } = matchExpenseDetailCategory(group, category, expenseDetails)
  const title = category.categoryName ?? 'Uncategorized'

  return (
    <section
      id={id}
      role="region"
      aria-labelledby={headingId}
      className="mt-2 space-y-3 rounded-md border bg-muted/20 p-3 text-xs"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="space-y-0.5">
          <h5 id={headingId} className="font-semibold text-foreground">
            {title}
            {isLegacyLabel && <span className="ml-1.5 font-normal text-muted-foreground">(legacy label)</span>}
          </h5>
          <p className="text-muted-foreground">
            {group.groupName} · {basis} · amounts in {currency}
          </p>
        </div>
        <p className="font-semibold tabular-nums">
          Total: {formatCents(category.amountCents)} {currency}
        </p>
      </div>

      <p className="rounded border border-border/60 bg-background px-2 py-1 text-muted-foreground">
        <span className="font-medium text-foreground">Report context:</span> {expenseDetails.context}
      </p>

      {failure !== null || entry === null ? (
        <div role="alert" className="rounded border border-amber-300 bg-amber-50 p-2 text-amber-950">
          {failure === 'mismatch'
            ? `Expense details total does not match this statement line (${formatCents(category.amountCents)} ${currency}). No contributing lines are shown.`
            : failure === 'ambiguous'
              ? 'Expense details contain more than one matching entry for this category. No contributing lines are shown.'
              : 'Expense details are unavailable for this category in this report context. No live data or other category has been substituted.'}
        </div>
      ) : entry.lines.length === 0 ? (
        <p className="text-muted-foreground">No contributing lines were recorded for this category.</p>
      ) : (
        <ul aria-label="Contributing expense lines" className="divide-y rounded border bg-background">
          {entry.lines.map((line, index) => (
            <ExpenseLineRow key={`${line.date}-${index}`} line={line} currency={currency} />
          ))}
        </ul>
      )}
    </section>
  )
}

function ExpenseLineRow({
  line,
  currency,
}: {
  line: DetailCategory['lines'][number]
  currency: string
}): ReactNode {
  const isFullEntry = line.bankAmountCents !== null && line.contributionCents === line.bankAmountCents

  if (line.state === 'withheld') {
    return (
      <li className="space-y-1 p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-muted-foreground">{line.date}</span>
          <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground">Withheld</span>
        </div>
        <p className="text-muted-foreground">
          Line details and evidence references are withheld for this scope. Included contribution:{' '}
          <span className="font-medium tabular-nums text-foreground">{formatCents(line.contributionCents)} {currency}</span>.
        </p>
      </li>
    )
  }

  return (
    <li className="space-y-2 p-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <p className="font-medium text-foreground">
            <span>{line.date}</span>
            {line.state === 'available' && line.payee && <span> · {line.payee}</span>}
          </p>
          {line.state === 'available' && line.description && <p className="break-words text-muted-foreground">{line.description}</p>}
        </div>
        {line.state === 'unavailable' ? (
          <span className="rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-900">Unavailable</span>
        ) : (
          <span className="text-muted-foreground">{isFullEntry ? 'Full bank entry' : 'Partial portion of entry'}</span>
        )}
      </div>

      {line.state === 'unavailable' && (
        <p className="text-amber-900">
          Details could not be recovered for this snapshot entry; live data is not substituted.
        </p>
      )}

      <dl className="grid grid-cols-1 gap-1 sm:grid-cols-2 sm:gap-3">
        <div className="flex items-baseline justify-between gap-2 sm:block">
          <dt className="text-muted-foreground">Contribution to category</dt>
          <dd className="font-semibold tabular-nums">{formatCents(line.contributionCents)} {currency}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-2 sm:block">
          <dt className="text-muted-foreground">Whole bank entry</dt>
          <dd className="tabular-nums">
            {line.state !== 'available' || line.bankAmountCents === null ? 'Not recorded' : `${formatCents(line.bankAmountCents)} ${currency}`}
          </dd>
        </div>
      </dl>

      {line.state === 'available' && (
        <div className="space-y-1">
          {line.links.length > 0 ? (
            <ul aria-label="Evidence references" className="flex flex-wrap gap-x-3 gap-y-1">
              {line.links.map((link, linkIndex) => (
                <li key={`${link.href}-${linkIndex}`}>
                  <a href={link.href} className="font-medium text-primary underline underline-offset-2">
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          ) : !line.note && (
            <p className="text-muted-foreground">No linked evidence references.</p>
          )}
          {line.note && <p className="text-muted-foreground">{line.note}</p>}
        </div>
      )}
    </li>
  )
}
