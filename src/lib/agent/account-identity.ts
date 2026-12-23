// Account identity for assistant reads (bank-account-management SDD §3).
//
// Names are labels, not keys: owners may have several accounts called
// "Checking". Assistant totals therefore group by account id and display the
// name, identifying accounts by id whenever names overlap. A single-account
// lookup by an ambiguous name asks for clarification instead of silently
// merging distinct accounts; explicit ids and explicit multi-account queries
// stay possible. Archived accounts remain valid for historical questions.

export interface AccountIdentity {
  id: string
  name: string
  currency?: string | null
  type?: string | null
  archivedAt?: Date | string | null
}

export type AccountStatus = 'active' | 'archived'

export function accountStatus(account: Pick<AccountIdentity, 'archivedAt'>): AccountStatus {
  return account.archivedAt ? 'archived' : 'active'
}

/** Names used by more than one account in the given list. */
export function duplicateAccountNames(
  accounts: readonly Pick<AccountIdentity, 'name'>[],
): Set<string> {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const account of accounts) {
    if (seen.has(account.name)) duplicates.add(account.name)
    seen.add(account.name)
  }
  return duplicates
}

/**
 * Display label for one account: the name, suffixed with its id when that
 * name is shared by another account in `duplicateNames`.
 */
export function formatAccountLabel(
  account: { id?: string | null; name: string },
  duplicateNames?: ReadonlySet<string>,
): string {
  if (account.id && duplicateNames?.has(account.name)) {
    return `${account.name} [id: ${account.id}]`
  }
  return account.name
}

/**
 * One-line account description for snapshots and clarification lists, e.g.
 * `Checking [id: acc-1, USD, CHECKING, active]`. The status part is only
 * included when `archivedAt` was actually selected, so callers that did not
 * load it never claim an account is active.
 */
export function describeAccount(account: AccountIdentity): string {
  const parts: string[] = [`id: ${account.id}`]
  if (account.currency) parts.push(account.currency)
  if (account.type) parts.push(account.type)
  if ('archivedAt' in account) parts.push(accountStatus(account))
  return `${account.name} [${parts.join(', ')}]`
}

export function ambiguousAccountMessage(
  name: string,
  candidates: readonly AccountIdentity[],
): string {
  const lines = candidates.map(candidate => `  - ${describeAccount(candidate)}`)
  return [
    `Ambiguous account name "${name}": ${candidates.length} owned accounts use this name, so a single-account lookup by name would merge distinct accounts.`,
    'Which account did you mean? Retry with accountIds set to one of these ids, or pass several accountIds/accountNames for an explicit multi-account query:',
    ...lines,
    'No transactions were queried and no totals are returned.',
  ].join('\n')
}

export type AccountFilterResolution =
  | { ok: true; accountIds: string[] | undefined }
  | { ok: false; message: string; ambiguousName?: string; candidates?: AccountIdentity[] }

/**
 * Resolve an account filter against the owner's accounts (already scoped to
 * the owner by the caller). Explicit ids take precedence over names.
 * `accountIds: undefined` means "no account filter" (all owned accounts).
 */
export function resolveAccountFilter(
  ownedAccounts: readonly AccountIdentity[],
  filter: { accountIds?: string[]; accountNames?: string[] },
): AccountFilterResolution {
  const requestedIds = [...new Set((filter.accountIds ?? []).filter(Boolean))]
  if (requestedIds.length) {
    const ownedIds = new Set(ownedAccounts.map(account => account.id))
    const unknownIds = requestedIds.filter(id => !ownedIds.has(id))
    if (unknownIds.length) {
      return {
        ok: false,
        message: `No owned account found for account id(s): ${unknownIds.join(', ')}. Use get_accounts to list owned account ids. No transactions were queried and no totals are returned.`,
      }
    }
    return { ok: true, accountIds: requestedIds }
  }

  const requestedNames = [...new Set((filter.accountNames ?? []).map(name => name?.trim()).filter(Boolean) as string[])]
  if (!requestedNames.length) return { ok: true, accountIds: undefined }

  const matchesFor = (name: string) => ownedAccounts.filter(account => account.name === name)

  if (requestedNames.length === 1) {
    const [name] = requestedNames
    const matches = matchesFor(name)
    if (matches.length === 0) {
      return {
        ok: false,
        message: `No owned account named "${name}". Use get_accounts to list owned accounts. No transactions were queried and no totals are returned.`,
      }
    }
    if (matches.length > 1) {
      return { ok: false, message: ambiguousAccountMessage(name, matches), ambiguousName: name, candidates: matches }
    }
    return { ok: true, accountIds: [matches[0].id] }
  }

  // Explicit multi-account query by name: allowed even when one of the names
  // is shared — every matching account is included and downstream grouping
  // stays by id, so the accounts remain distinct.
  const unknownNames = requestedNames.filter(name => matchesFor(name).length === 0)
  if (unknownNames.length) {
    return {
      ok: false,
      message: `No owned account named ${unknownNames.map(name => `"${name}"`).join(', ')}. Use get_accounts to list owned accounts. No transactions were queried and no totals are returned.`,
    }
  }
  const accountIds: string[] = []
  for (const name of requestedNames) {
    for (const match of matchesFor(name)) {
      if (!accountIds.includes(match.id)) accountIds.push(match.id)
    }
  }
  return { ok: true, accountIds }
}
