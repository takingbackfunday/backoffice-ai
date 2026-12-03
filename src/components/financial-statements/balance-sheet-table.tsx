'use client'

import type { BalanceSheet } from '@/lib/financial-statements/types'
import { formatCents } from './fmt'

/** The lender-facing balance sheet with its visible equity tie. */
export function BalanceSheetTable({ sheet, currency }: {
  sheet: BalanceSheet
  currency: string
}) {
  const row = (label: string, value: number, { bold = false, indent = false }: { bold?: boolean; indent?: boolean } = {}) => (
    <tr key={label} className={bold ? 'border-t font-medium' : ''}>
      <td className={`py-0.5 ${indent ? 'pl-4' : ''}`}>{label}</td>
      <td className="py-0.5 text-right tabular-nums">{formatCents(value)}</td>
    </tr>
  )

  return (
    <div className="space-y-4 text-xs">
      <div>
        <p className="text-sm font-semibold">Balance sheet as of {sheet.asOfDate}</p>
        <p className="text-muted-foreground">Book, cash basis · unaudited · amounts in {currency}</p>
      </div>

      <table className="w-full">
        <tbody>
          <tr><td colSpan={2} className="pt-2 font-semibold">Assets</td></tr>
          {sheet.accounts.filter(account => account.kind === 'CASH').map(account =>
            row(account.accountName, account.balanceCents, { indent: true }))}
          {sheet.fixedAssets.map(asset =>
            row(`${asset.label} (net of accumulated depreciation)`, asset.netCents, { indent: true }))}
          {sheet.otherAssets.map(item => row(item.label, item.amountCents, { indent: true }))}
          {row('Total assets', sheet.totalAssetsCents, { bold: true })}

          <tr><td colSpan={2} className="pt-3 font-semibold">Liabilities</td></tr>
          {sheet.accounts.filter(account => account.kind === 'CREDIT_CARD').map(account =>
            row(`${account.accountName} (owed)`, -account.balanceCents, { indent: true }))}
          {sheet.debts.filter(debt => !debt.isCard).map(debt =>
            row(debt.creditor, debt.balanceCents, { indent: true }))}
          {row('Tenant security deposits held', sheet.depositsHeldCents, { indent: true })}
          {sheet.otherLiabilities.map(item => row(item.label, item.amountCents, { indent: true }))}
          {row('Total liabilities', sheet.totalLiabilitiesCents, { bold: true })}

          <tr><td colSpan={2} className="pt-3 font-semibold">Equity</td></tr>
          {row(`Opening equity (as of ${sheet.openingDate})`, sheet.openingEquityCents, { indent: true })}
          {row('Year-to-date net income', sheet.netIncomeCents, { indent: true })}
          {row('Owner contributions', sheet.contributionsCents, { indent: true })}
          {row('Owner draws', -sheet.drawsCents, { indent: true })}
          {row('Expected equity', sheet.expectedEquityCents, { bold: true })}
          {row('Unreconciled difference', sheet.unreconciledDifferenceCents, { bold: true })}
          {row('Total equity and liabilities', sheet.totalLiabilitiesCents + sheet.expectedEquityCents + sheet.unreconciledDifferenceCents, { bold: true })}
        </tbody>
      </table>

      <p className="text-muted-foreground">
        The difference is a visible line, never a plug: it is expected equity compared with net assets, and the
        attribution below names its causes.
      </p>
    </div>
  )
}
