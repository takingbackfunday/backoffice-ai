import { accountLabels, isAccountActive } from '@/lib/account-labels'
export { isAccountActive }

/** Account shapes entering the transactions UI: server page, GET /api/accounts, or row relations. */
export interface TransactionAccountOption {
  id: string
  name: string
  currency?: string | null
  institution?: { name: string } | null
  institutionName?: string | null
  /** ISO timestamp when archived; absent/null means active (pre-archive payloads included). */
  archivedAt?: string | Date | null
}

function institutionName(account: TransactionAccountOption): string | undefined {
  return account.institutionName ?? account.institution?.name ?? undefined
}

/** Display label that keeps same-name accounts distinct: name · institution · currency (· Archived). */
export function accountOptionLabel(account: TransactionAccountOption): string {
  const parts = [account.name, institutionName(account), account.currency ?? undefined]
    .filter((part): part is string => Boolean(part?.trim()))
  const joined = [...new Set(parts)].join(' · ')
  return isAccountActive(account) ? joined : `${joined} · Archived`
}

/** Column-filter / picker options keyed by account ID, never by (possibly duplicated) name. */
export function accountFilterOptions(accounts: readonly TransactionAccountOption[]) {
  return Array.from(accountLabels(accounts, accountOptionLabel), ([value, label]) => ({ value, label }))
}
