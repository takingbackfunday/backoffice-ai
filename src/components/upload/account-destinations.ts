import type { Account } from './new-account-form'
import { accountLabels, isAccountActive } from '@/lib/account-labels'

/**
 * Upload destinations (bank-account-management SDD §2): only active accounts
 * may receive new uploads. Archived accounts stay valid history elsewhere,
 * but are never offered here. A stale selection (archived, deleted, or
 * outside a review's scope) is cleared — never silently replaced.
 */

export const ACCOUNT_ARCHIVED_MESSAGE =
  'That account is archived. Restore it in Bank Accounts first, or choose a different account — we have not picked a replacement.'

export function activeAccountDestinations<T extends Pick<Account, 'archivedAt'>>(accounts: T[]): T[] {
  return accounts.filter(isAccountActive)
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
  return accounts.some(account => account.id === accountId && isAccountActive(account))
    ? accountId
    : null
}

export function accountOptionLabels(accounts: readonly Account[]): Map<string, string> {
  return accountLabels(accounts, a => {
    const hint = a.bankAccountHint?.trim()
    return `${a.name} · ${a.institution.name} · ${a.currency}${hint ? ` · ${hint}` : ''}`
  })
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
