import type { Account } from './new-account-form'

/**
 * Upload destinations (bank-account-management SDD §2): only active accounts
 * may receive new uploads. Archived accounts stay valid history elsewhere,
 * but are never offered here. A stale selection (archived, deleted, or
 * outside a review's scope) is cleared — never silently replaced.
 */

export const ACCOUNT_ARCHIVED_MESSAGE =
  'That account is archived. Restore it in Bank Accounts first, or choose a different account — we have not picked a replacement.'

export function isArchivedAccount(account: Pick<Account, 'archivedAt'>): boolean {
  return account.archivedAt != null && account.archivedAt !== ''
}

export function activeAccountDestinations<T extends Pick<Account, 'archivedAt'>>(accounts: T[]): T[] {
  return accounts.filter((account) => !isArchivedAccount(account))
}

/**
 * Keep `accountId` only when it is one of the active destinations.
 * Returns null otherwise — deliberately never substitutes another account,
 * not even the sole remaining one.
 */
export function resolveActiveAccountId<T extends Pick<Account, 'id' | 'archivedAt'>>(
  accountId: string | null | undefined,
  accounts: readonly T[],
): string | null {
  if (!accountId) return null
  return activeAccountDestinations([...accounts]).some((account) => account.id === accountId)
    ? accountId
    : null
}

const ACCOUNT_TYPE_LABELS: Record<string, string> = {
  CHECKING: 'Checking',
  SAVINGS: 'Savings',
  CREDIT_CARD: 'Credit card',
  DEBIT_CARD: 'Debit card',
  BUSINESS_CHECKING: 'Business checking',
  TRUST_ACCOUNT: 'Trust account',
}

export function accountTypeLabel(type?: string | null): string | null {
  if (!type) return null
  return ACCOUNT_TYPE_LABELS[type] ?? type
}

function baseLabel(account: Account): string {
  return `${account.name} · ${account.institution.name} · ${account.currency}`
}

/**
 * Option labels for the account select. Accounts that would otherwise read
 * identically (same name, institution and currency) are disambiguated with
 * their type and a short id reference, escalating to the full id if the short
 * reference still collides.
 */
export function accountOptionLabels(accounts: readonly Account[]): Map<string, string> {
  const baseCounts = new Map<string, number>()
  for (const account of accounts) {
    const base = baseLabel(account)
    baseCounts.set(base, (baseCounts.get(base) ?? 0) + 1)
  }

  const labels = new Map<string, string>()
  for (const account of accounts) {
    const base = baseLabel(account)
    if ((baseCounts.get(base) ?? 0) <= 1) {
      labels.set(account.id, base)
      continue
    }
    const parts = [base]
    const typeLabel = accountTypeLabel(account.type)
    if (typeLabel) parts.push(typeLabel)
    parts.push(`ref ${account.id.slice(-6)}`)
    labels.set(account.id, parts.join(' · '))
  }

  // Escalate any still-duplicated labels to the full id so every option is distinct.
  const labelCounts = new Map<string, number>()
  for (const label of labels.values()) labelCounts.set(label, (labelCounts.get(label) ?? 0) + 1)
  for (const account of accounts) {
    const label = labels.get(account.id)!
    if ((labelCounts.get(label) ?? 0) > 1) labels.set(account.id, `${label} (${account.id})`)
  }

  return labels
}

/** True for the server's 409 ACCOUNT_ARCHIVED response (top-level `code`). */
export function isAccountArchivedError(status: number, body: unknown): boolean {
  return status === 409 && !!body && typeof body === 'object' &&
    (body as { code?: unknown }).code === 'ACCOUNT_ARCHIVED'
}

/**
 * Explanation shown when a previously selected, profile-default, or deep-linked
 * account had to be cleared. Null while a destination is selected.
 */
export function staleSelectionMessage(args: {
  accountId: string | null | undefined
  profileAccountStale?: boolean
  deepLinkStale?: boolean
  clearedSelection?: boolean
}): string | null {
  if (args.accountId) return null
  if (args.profileAccountStale) {
    return 'The account saved for this file format is no longer available for upload (it may be archived). Your saved column mapping is kept — choose an account. We have not picked a replacement.'
  }
  if (args.deepLinkStale) {
    return 'The account linked from elsewhere is no longer available for upload (it may be archived). Choose an account — we have not picked a replacement.'
  }
  if (args.clearedSelection) {
    return 'The previously selected account is no longer available for upload (it may be archived). Choose an account — we have not picked a replacement.'
  }
  return null
}
