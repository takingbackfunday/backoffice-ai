'use client'

import type { IncomeStatement } from '@/lib/financial-statements/types'
import { formatCents } from './fmt'

/** The lender-facing income statement: groups, with category sub-lines. */
export function IncomeStatementTable({ statement, currency }: {
  statement: IncomeStatement
  currency: string
}) {
  const section = (title: string, groups: IncomeStatement['revenue']) => (
    <div>
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h4>
      <table className="w-full text-xs">
        <tbody>
          {groups.length === 0 && <tr><td className="py-0.5 text-muted-foreground">None</td><td /></tr>}
          {groups.map(group => (
            <tr key={group.groupId} className="align-top">
              <td className="py-0.5 pr-3">
                <details>
                  <summary className="cursor-pointer">{group.groupName}</summary>
                  <ul className="pl-4 text-muted-foreground">
                    {group.categories.map(category => (
                      <li key={category.categoryId ?? category.categoryName ?? 'none'} className="flex justify-between">
                        <span>{category.categoryName ?? 'Uncategorized'}</span>
                        <span className="tabular-nums">{formatCents(category.amountCents)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              </td>
              <td className="py-0.5 text-right tabular-nums">{formatCents(group.amountCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )

  const totals = (items: [string, number][]) => (
    <table className="w-full text-xs">
      <tbody>
        {items.map(([label, value]) => (
          <tr key={label} className="border-t">
            <td className="py-1 font-medium">{label}</td>
            <td className="py-1 text-right font-medium tabular-nums">{formatCents(value)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm font-semibold">{statement.label}</p>
        <p className="text-xs text-muted-foreground">{statement.revenue.some(group => group.groupId === 'non-cash:deposit-income') ?
          'Modified cash basis · includes non-cash deposit income' : 'Cash basis'} · unaudited · amounts in {currency}</p>
      </div>
      {section('Revenue', statement.revenue)}
      {section('Operating expenses', statement.operatingExpenses)}
      {totals([['Net operating income', statement.netOperatingIncomeCents]])}
      {section('Interest', statement.interest)}
      {statement.depreciationCents !== 0 && totals([['Depreciation (non-cash)', statement.depreciationCents]])}
      {totals([['Net income', statement.netIncomeCents]])}
      {statement.unclassified.count > 0 && (
        <p className="text-xs text-amber-800">
          Unclassified activity (net): {formatCents(statement.unclassified.netCents)} over {statement.unclassified.count} row(s)
          — prints as its own line when waived, never inside a P&amp;L line.
        </p>
      )}
      <div className="rounded-md border p-3 text-xs space-y-1">
        <p className="font-semibold">Memo — for discussion; the lender computes its own</p>
        <p>EBITDA: {formatCents(statement.memo.ebitdaCents)}</p>
        <p>Annual debt service: {statement.memo.annualDebtServiceCents === null ? 'not shown — a debt is missing its payment' : formatCents(statement.memo.annualDebtServiceCents)}</p>
        {statement.memo.dscr !== null && <p>Coverage (indicative): {statement.memo.dscr.toFixed(2)}x</p>}
      </div>
    </div>
  )
}
