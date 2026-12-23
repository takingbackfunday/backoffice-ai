/** Account shapes entering the transactions UI: server page, GET /api/accounts, or row relations. */
export interface TransactionAccountOption {
  id: string
  name: string
  currency?: string | null
  institution?: { name: string } | null
  institutionName?: string | null
  /** ISO timestamp when archived; absent/null means active (pre-archive payloads included). */
  archivedAt?: string | Date | null
  isActive?: boolean
}

export function isAccountActive(account: Pick<TransactionAccountOption, 'archivedAt' | 'isActive'>): boolean {
  if (typeof account.isActive === 'boolean') return account.isActive
  return account.archivedAt == null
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
  return accounts.map((account) => ({ value: account.id, label: accountOptionLabel(account) }))
}

/**
 * Destination options for new manual entries: active accounts only. A stale
 * selection pointing at an archived account is kept (rendered disabled by the
 * caller) so the user sees what happened instead of a silent replacement.
 */
export function newEntryAccountOptions(
  accounts: readonly TransactionAccountOption[],
  selectedId: string | null | undefined,
): TransactionAccountOption[] {
  const active = accounts.filter(isAccountActive)
  if (!selectedId || active.some((account) => account.id === selectedId)) return active
  const stale = accounts.find((account) => account.id === selectedId)
  return stale ? [...active, stale] : active
}
