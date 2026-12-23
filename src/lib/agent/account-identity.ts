// Account identity for assistant reads: names are labels, not keys.
// Totals group by account id; a single ambiguous name asks for clarification
// instead of merging accounts. Explicit ids and multi-account queries work.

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

/** Always show the id when known: `Checking [id: acc-1]`. */
export function formatAccountLabel(account: { id?: string | null; name: string }): string {
  return account.id ? `${account.name} [id: ${account.id}]` : account.name
}

/** `Checking [id: acc-1, USD, CHECKING, active]` — status only if archivedAt was selected. */
export function describeAccount(account: AccountIdentity): string {
  const parts: string[] = [`id: ${account.id}`]
  if (account.currency) parts.push(account.currency)
  if (account.type) parts.push(account.type)
  if ('archivedAt' in account) parts.push(accountStatus(account))
  return `${account.name} [${parts.join(', ')}]`
}

/** Trim/dedupe an account filter; ids take precedence over names downstream. */
export function normalizeAccountFilter(filter: { accountIds?: string[]; accountNames?: string[] }) {
  return {
    accountIds: [...new Set((filter.accountIds ?? []).filter(Boolean))],
    accountNames: [...new Set((filter.accountNames ?? []).map(name => name?.trim()).filter(Boolean) as string[])],
  }
}

export type AccountFilterResolution =
  | { ok: true; accountIds: string[] | undefined }
  | { ok: false; message: string; ambiguousName?: string; candidates?: AccountIdentity[] }

function ambiguousAccountMessage(name: string, candidates: readonly AccountIdentity[]): string {
  return [
    `Ambiguous account name "${name}": ${candidates.length} owned accounts use this name, so a single-account lookup by name would merge distinct accounts.`,
    'Which account did you mean? Retry with accountIds set to one of these ids, or pass several accountIds/accountNames for an explicit multi-account query:',
    ...candidates.map(candidate => `  - ${describeAccount(candidate)}`),
    'No transactions were queried and no totals are returned.',
  ].join('\n')
}

/** Resolve a filter against the owner's accounts. `undefined` ids = no filter. */
export function resolveAccountFilter(
  ownedAccounts: readonly AccountIdentity[],
  filter: { accountIds?: string[]; accountNames?: string[] },
): AccountFilterResolution {
  const { accountIds: requestedIds, accountNames: requestedNames } = normalizeAccountFilter(filter)
  if (requestedIds.length) {
    const ownedIds = new Set(ownedAccounts.map(account => account.id))
    const unknownIds = requestedIds.filter(id => !ownedIds.has(id))
    if (unknownIds.length) {
      return { ok: false, message: `No owned account found for account id(s): ${unknownIds.join(', ')}. Use get_accounts to list owned account ids. No transactions were queried and no totals are returned.` }
    }
    return { ok: true, accountIds: requestedIds }
  }
  if (!requestedNames.length) return { ok: true, accountIds: undefined }

  const matchesFor = (name: string) => ownedAccounts.filter(account => account.name === name)

  // Single name: must match exactly one account, otherwise clarify / fail.
  if (requestedNames.length === 1) {
    const [name] = requestedNames
    const matches = matchesFor(name)
    if (matches.length === 0) {
      return { ok: false, message: `No owned account named "${name}". Use get_accounts to list owned accounts. No transactions were queried and no totals are returned.` }
    }
    if (matches.length > 1) {
      return { ok: false, message: ambiguousAccountMessage(name, matches), ambiguousName: name, candidates: matches }
    }
    return { ok: true, accountIds: [matches[0].id] }
  }

  // Explicit multi-name query: every match included; grouping stays by id.
  const unknownNames = requestedNames.filter(name => matchesFor(name).length === 0)
  if (unknownNames.length) {
    return { ok: false, message: `No owned account named ${unknownNames.map(name => `"${name}"`).join(', ')}. Use get_accounts to list owned accounts. No transactions were queried and no totals are returned.` }
  }
  const accountIds: string[] = []
  for (const name of requestedNames) {
    for (const match of matchesFor(name)) {
      if (!accountIds.includes(match.id)) accountIds.push(match.id)
    }
  }
  return { ok: true, accountIds }
}
