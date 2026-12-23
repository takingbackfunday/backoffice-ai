import type { ReviewDetail } from '@/lib/domain/review-schemas'
import { moneyText } from './format'
import { card } from './styles'

export function ReviewTotals({ totals }: { totals: ReviewDetail['totals'] }) {
  if (!totals.length) return null
  return (
    <details className={card}>
      <summary className="min-h-11 cursor-pointer">
        <h2 id="totals-heading" className="inline text-lg font-semibold">Totals and activity</h2>
      </summary>
      <h3 className="font-medium">Bank totals by currency</h3>
      {totals.some(t => t.truncated) && (
        <p role="alert" className="text-amber-800">Only the first 10,000 bank records were counted. Totals are incomplete.</p>
      )}
      <div className="grid gap-3">
        {totals.map(total => (
          <div key={total.currency} className="min-w-0 rounded-lg border p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-medium">{total.currency} · {total.transactionCount} bank records</h3>
              <span className="text-muted-foreground">Net {moneyText(total.currency, total.net)}</span>
            </div>
            <p className="mt-1">
              Money in {moneyText(total.currency, total.inflow)} · Money out {moneyText(total.currency, total.outflow)}
            </p>
            <p className="mt-1">
              Business measures (assigned only): in {moneyText(total.currency, total.assignedInflow)} · out {moneyText(total.currency, total.assignedOutflow)}
            </p>
            <p className="mt-1">
              Personal excluded {moneyText(total.currency, total.personalNet)} · Overhead {moneyText(total.currency, total.overheadNet)}
            </p>
            <p className="mt-1">
              Undecided (excluded from business measures): in {moneyText(total.currency, total.undecidedInflow)} · out {moneyText(total.currency, total.undecidedOutflow)}
              {total.undecidedLines > 0 && <> · {total.undecidedLines} {total.undecidedLines === 1 ? 'line' : 'lines'}</>}
            </p>
          </div>
        ))}
      </div>
    </details>
  )
}
