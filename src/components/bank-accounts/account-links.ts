import { accountRef } from './account-ref'

/**
 * Pure row-link helpers for the Bank Accounts surface (SDD bank-to-books §5 D2):
 * lookalike accounts carry a human distinguishing reference, month links carry
 * explicit UTC calendar bounds plus a `returnTo=/bank-accounts`, and upload
 * links are only built for active accounts by the caller.
 */

export interface AccountRefSource {
  id: string
  bankAccountHint?: string | null
}

/** Owner-supplied hint (e.g. last digits) when present, else the short id ref. */
export function accountDistinguishingRef(account: AccountRefSource): string {
  const hint = account.bankAccountHint?.trim()
  return hint ? hint : accountRef(account.id)
}

export interface MonthRange {
  dateFrom: string
  dateTo: string
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/**
 * UTC calendar month containing `date` shifted by `monthOffset` months
 * (0 = this month, -1 = last month). Bounds are inclusive YYYY-MM-DD days.
 */
export function monthRangeUtc(date: Date, monthOffset: 0 | -1): MonthRange {
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth() + monthOffset
  const first = new Date(Date.UTC(year, month, 1))
  const nextFirst = new Date(Date.UTC(year, month + 1, 1))
  const lastDay = new Date(nextFirst.getTime() - 86_400_000)
  return {
    dateFrom: `${first.getUTCFullYear()}-${pad2(first.getUTCMonth() + 1)}-01`,
    dateTo: `${lastDay.getUTCFullYear()}-${pad2(lastDay.getUTCMonth() + 1)}-${pad2(lastDay.getUTCDate())}`,
  }
}

export function accountTransactionsHref(accountId: string): string {
  return `/transactions?accountId=${encodeURIComponent(accountId)}`
}

export function accountMonthTransactionsHref(accountId: string, date: Date, monthOffset: 0 | -1): string {
  const { dateFrom, dateTo } = monthRangeUtc(date, monthOffset)
  return `/transactions?accountId=${encodeURIComponent(accountId)}&dateFrom=${dateFrom}&dateTo=${dateTo}&returnTo=${encodeURIComponent('/bank-accounts')}`
}

export function accountUploadHref(accountId: string): string {
  return `/upload?accountId=${encodeURIComponent(accountId)}`
}
