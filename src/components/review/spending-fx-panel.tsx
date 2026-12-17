'use client'

import { useSpendingFx } from './hooks/use-spending-fx'
import { moneyText } from './format'
import { card, field } from './styles'

const TARGETS = ['USD', 'EUR', 'GBP'] as const

/**
 * Stage C C4 (HA-C2): spending & FX explanations. Read-only.
 * Default: per-currency original-currency totals. Converted values only
 * appear after the owner explicitly picks a target currency; missing
 * rates render as em dashes, never as the original amount.
 * One monthly rate (scope start month) applies to all months; the
 * panel labels it so multi-month scopes do not imply per-month pricing.
 */
export function SpendingFxPanel({ reviewId }: { reviewId: string }) {
  const { summary, loading, error, target, load } = useSpendingFx(reviewId)

  return (
    <section aria-labelledby="spending-fx-heading" className={card}>
      <h2 id="spending-fx-heading" className="text-lg font-semibold">Spending by currency</h2>
      <p className="text-muted-foreground">
        Spending only. Transfers, card settlements, and loan principal are separate.
        Interest is part of spending.
      </p>
      <div className="space-y-2">
        <label className="block font-medium" htmlFor="spending-fx-target">Convert to (optional)</label>
        <select id="spending-fx-target" className={field} value={target ?? ''}
          onChange={event => void load(event.target.value || null)} disabled={loading}>
          <option value="">No conversion (original currencies)</option>
          {TARGETS.map(code => <option key={code} value={code}>{code}</option>)}
        </select>
        {summary?.targetCurrency && summary.rateMonth && summary.rateSource && (
          <p className="text-muted-foreground">
            One monthly rate for all months in this review: Rate month {summary.rateMonth} · {summary.rateSource}.
            Unmatched internal movements may be included in spending.
          </p>
        )}
      </div>

      {loading && <p role="status">Loading spending…</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}

      {summary && summary.truncated && (
        <p role="alert" className="text-amber-800">
          Only the first 10,000 bank records were counted. Spending is incomplete.
        </p>
      )}

      {summary && summary.missingCurrencies.length > 0 && (
        <p role="alert" className="text-amber-800">
          No ECB rate for {summary.missingCurrencies.join(', ')} → {summary.targetCurrency}
          ({summary.rateMonth}). Those currencies show original amounts only.
          No cross-currency total is shown.
        </p>
      )}

      {summary && (
        <div className="grid gap-3">
          {summary.totals.map(total => (
            <div key={total.currency} className="min-w-0 rounded-lg border p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-medium">{total.currency} · {total.transactionCount} bank records</h3>
                {total.fx && (
                  <span className="text-muted-foreground">
                    Rate {total.fx.rate} · {total.fx.rateSource} · {total.fx.rateMonth}
                  </span>
                )}
                {!total.fx && summary.targetCurrency && total.currency === summary.targetCurrency && (
                  <span className="text-muted-foreground">Same currency</span>
                )}
              </div>
              <p className="mt-1">
                Spending in {moneyText(total.currency, total.spendingInflow)} · out {moneyText(total.currency, total.spendingOutflow)}
                {summary.targetCurrency && (
                  <> · converted {total.converted?.spendingOutflow ? `${summary.targetCurrency} ${total.converted.spendingOutflow}` : '—'}</>
                )}
              </p>
              <p className="mt-1">
                Transfers {moneyText(total.currency, total.transferOutflow)} out · Card settlements {moneyText(total.currency, total.cardSettlementOutflow)} out
              </p>
              <p className="mt-1">
                Loan principal {moneyText(total.currency, total.loanPrincipalOutflow)} out · Loan interest (in spending) {moneyText(total.currency, total.loanInterestOutflow)}
              </p>
              <p className="mt-1">
                Loan proceeds {moneyText(total.currency, total.loanProceedsInflow)} in · Other non-spending {moneyText(total.currency, total.otherNonSpendingOutflow)} out
              </p>
              <p className="mt-1">
                Personal {moneyText(total.currency, total.personalNet)} · Overhead {moneyText(total.currency, total.overheadNet)}
              </p>
              {total.undecidedLines > 0 && (
                <p className="mt-1">
                  Undecided: in {moneyText(total.currency, total.undecidedInflow)} · out {moneyText(total.currency, total.undecidedOutflow)}
                  {' '}· {total.undecidedLines} {total.undecidedLines === 1 ? 'line' : 'lines'}
                </p>
              )}
              {summary.targetCurrency && total.missingFx && (
                <p className="mt-1 text-amber-800">
                  No ECB rate for {total.currency} → {summary.targetCurrency}. Converted amounts unavailable.
                </p>
              )}
            </div>
          ))}
          {summary.totals.length === 0 && <p className="text-muted-foreground">No bank records in this review scope.</p>}
        </div>
      )}
    </section>
  )
}
