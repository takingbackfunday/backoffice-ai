/** Tiny client for the finance envelope routes (`{data, error, meta?}`). */
export async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
  })
  const body = await response.json().catch(() => null) as { data?: T; error?: string | null } | null
  if (!response.ok) throw new Error(body?.error || `Request failed (${response.status}).`)
  return body?.data as T
}

export const fmtCents = (cents: number | null | undefined): string =>
  cents === null || cents === undefined ? '—' : `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

/** "1234.5" → 123450 cents (form field; server re-validates integer cents). */
export function dollarsToCents(value: string): number {
  const trimmed = value.trim()
  if (!trimmed) return 0
  const negative = trimmed.startsWith('-')
  const [whole, fraction = ''] = trimmed.replace(/^-/, '').split('.')
  const cents = Number(whole || '0') * 100 + Number((fraction + '00').slice(0, 2) || '0')
  return negative ? -cents : cents
}

export const centsToDollars = (cents: number): string => (cents / 100).toFixed(2)

export type ProjectOption = { id: string; name: string }
