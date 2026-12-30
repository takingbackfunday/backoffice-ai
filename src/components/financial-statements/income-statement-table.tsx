'use client'

import { useId, useState } from 'react'
import type { IncomeStatement } from '@/lib/financial-statements/types'
import { formatCents } from './fmt'
import { ExpenseDetail, type ExpenseDetails } from './expense-detail'

type SelectedExpenseCategory = {
  groupId: string
  categoryId: string | null
  categoryName: string | null
}

const sameCategory = (left: SelectedExpenseCategory, right: SelectedExpenseCategory) =>
  left.groupId === right.groupId
  && left.categoryId === right.categoryId
  && left.categoryName === right.categoryName

/** The lender-facing income statement: groups, with category sub-lines. */
export function IncomeStatementTable({ statement, currency, expenseDetails }: {
  statement: IncomeStatement
  currency: string
  expenseDetails?: ExpenseDetails
}) {
  const [selectedExpense, setSelectedExpense] = useState<SelectedExpenseCategory | null>(null)
  const baseId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const basis = statement.revenue.some(group => group.groupId === 'non-cash:deposit-income')
    ? 'Modified cash basis · includes non-cash deposit income'
    : 'Cash basis'

  const section = (title: string, groups: IncomeStatement['revenue'], allowExpenseDrillDown = false) => {
    const drillDown = allowExpenseDrillDown && expenseDetails !== undefined
    const selectedGroup = drillDown && selectedExpense
      ? groups.find(group => group.groupId === selectedExpense.groupId) ?? null
      : null
    const selectedCategory = selectedGroup && selectedExpense
      ? selectedGroup.categories.find(category => sameCategory(
          { groupId: selectedGroup.groupId, categoryId: category.categoryId, categoryName: category.categoryName },
          selectedExpense,
        )) ?? null
      : null
    const panelId = selectedGroup && selectedCategory
      ? `${baseId}-expense-panel-${selectedGroup.categories.indexOf(selectedCategory)}`
      : undefined

    return (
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
                    {drillDown && group.groupId !== 'non-cash:escrow-disbursements' ? (
                      <ul className="pl-4 text-muted-foreground">
                        {group.categories.map(category => {
                          const identity: SelectedExpenseCategory = {
                            groupId: group.groupId,
                            categoryId: category.categoryId,
                            categoryName: category.categoryName,
                          }
                          const isSelected = selectedExpense !== null && sameCategory(identity, selectedExpense)
                          return (
                            <li key={JSON.stringify([category.categoryId, category.categoryName])}>
                              <button
                                type="button"
                                aria-expanded={isSelected}
                                aria-controls={isSelected ? panelId : undefined}
                                onClick={() => setSelectedExpense(isSelected ? null : identity)}
                                className={`flex w-full items-baseline justify-between gap-2 rounded px-1 py-0.5 text-left hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary${isSelected ? ' bg-muted font-medium text-foreground' : ''}`}
                              >
                                <span className="min-w-0 break-words">
                                  {category.categoryName ?? 'Uncategorized'}
                                  {category.categoryId === null && category.categoryName !== null && (
                                    <span className="ml-1 text-muted-foreground">(legacy label)</span>
                                  )}
                                </span>
                                <span className="shrink-0 tabular-nums">{formatCents(category.amountCents)}</span>
                              </button>
                            </li>
                          )
                        })}
                      </ul>
                    ) : (
                      <ul className="pl-4 text-muted-foreground">
                        {group.categories.map(category => (
                          <li key={category.categoryId ?? category.categoryName ?? 'none'} className="flex justify-between">
                            <span>{category.categoryName ?? 'Uncategorized'}</span>
                            <span className="tabular-nums">{formatCents(category.amountCents)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </details>
              </td>
              <td className="py-0.5 text-right tabular-nums">{formatCents(group.amountCents)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {drillDown && selectedGroup && selectedCategory && expenseDetails && (
        <ExpenseDetail
          id={panelId}
          group={selectedGroup}
          category={selectedCategory}
          expenseDetails={expenseDetails}
          currency={currency}
          basis={basis}
          headingId={`${panelId}-heading`}
        />
      )}
      </div>
    )
  }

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
        <p className="text-xs text-muted-foreground">{basis} · unaudited · amounts in {currency}</p>
      </div>
      {section('Revenue', statement.revenue)}
      {expenseDetails && statement.operatingExpenses.some(group => group.groupId !== 'non-cash:escrow-disbursements') && (
        <p className="text-xs text-muted-foreground">Expand an operating expense group and select a category to see what contributed.</p>
      )}
      {section('Operating expenses', statement.operatingExpenses, true)}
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
