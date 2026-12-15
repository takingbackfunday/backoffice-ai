import Link from 'next/link'
import type { UndecidedBusinessView } from '@/lib/domain/undecided-view'
import { button } from '@/components/review/styles'

/** D: generic display-only notice for any business owner with undecided rows.
 * Never enters revenue, expenses, matching, P&L, exports or tax math. */
export function UndecidedBusinessNotice({ snapshot }: { snapshot: UndecidedBusinessView }) {
  return (
    <section aria-labelledby="undecided-view-heading"
      className="rounded-lg border border-amber-300 bg-amber-50 p-3 space-y-2 text-sm text-amber-950">
      <div>
        <h3 id="undecided-view-heading" className="font-semibold">Undecided entries are excluded from business measures</h3>
        <p>
          These entries have no business destination yet (Unassigned or Unattributed). They stay in bank history and cash
          totals, but are left out of revenue, expenses, matching and reports until you assign them.
        </p>
      </div>
      <ul className="space-y-1 text-xs">
        {snapshot.totals.map(total => (
          <li key={total.currency}>
            <strong>{total.currency}</strong>: Undecided in {total.undecidedInflow} · out {total.undecidedOutflow}
            {' '}· {total.undecidedLines} {total.undecidedLines === 1 ? 'line' : 'lines'}
          </li>
        ))}
      </ul>
      {snapshot.truncated && (
        <p role="alert" className="text-xs text-amber-900">Only the first 10,000 bank records were included in this overview.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Link className={button} href="/review">Review undecided</Link>
        <Link className={button} href="/transactions">Open Transactions</Link>
      </div>
    </section>
  )
}
