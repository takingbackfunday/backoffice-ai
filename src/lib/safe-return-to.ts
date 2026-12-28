const transactionKeys = ['accountId', 'dateFrom', 'dateTo', 'categoryId', 'categoryGroupId', 'projectId', 'page']
const origin = 'https://return.invalid'

/** Only allow known, single-hop return destinations shared by server and client. */
export function safeReturnTo(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 2048 || !value.startsWith('/') ||
      value.startsWith('//') || /[\s\\#\p{Cc}]/u.test(value)) return null

  // Validate before URL normalization so traversal can never turn into a valid path.
  const [path] = value.split('?', 1)
  const allowed = path === '/transactions' ? transactionKeys
    : /^\/tax-close\/[A-Za-z0-9][A-Za-z0-9_-]*$/.test(path) ? ['periodId']
    : path === '/bank-accounts' || /^\/review\/[A-Za-z0-9][A-Za-z0-9_-]*$/.test(path) ? []
    : null
  if (!allowed) return null

  const url = new URL(value, origin)
  if (url.origin !== origin || url.pathname !== path) return null
  const seen = new Set<string>()
  for (const [key, param] of url.searchParams) {
    if (!allowed.includes(key) || seen.has(key) || !/^[A-Za-z0-9_-]+$/.test(param)) return null
    seen.add(key)
  }
  return value
}
