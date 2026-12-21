/**
 * Client-side helpers for the financial-statements screens. Money stays
 * integer cents end to end — parse/format use string math, never floats.
 */

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string, readonly lockedRowCount?: number) {
    super(message)
  }
}

type Envelope<T> = { data: T | null; error: string | null; meta?: { code?: string; lockedRowCount?: number } }

export async function statementsApi<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? 'GET',
    headers: init.body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  })
  const envelope = (await res.json().catch(() => null)) as Envelope<T> | null
  if (!res.ok || !envelope || envelope.error) {
    throw new ApiError(envelope?.error ?? 'Request failed. Please try again.', res.status, envelope?.meta?.code, envelope?.meta?.lockedRowCount)
  }
  return envelope.data as T
}

const CENTS_RE = /^-?\d{1,14}(?:\.\d{1,2})?$/

/** `"-1234.50"` → `-123450`; throws on non-money input. No floats involved. */
export function parseMoneyToCents(raw: string): number {
  const trimmed = raw.trim()
  if (!CENTS_RE.test(trimmed)) throw new Error(`Enter an amount like 1234.50, got "${raw}"`)
  const negative = trimmed.startsWith('-')
  const bare = negative ? trimmed.slice(1) : trimmed
  const [dollars, fraction = ''] = bare.split('.')
  const cents = Number(`${dollars}${(fraction + '00').slice(0, 2)}`)
  const signed = negative ? -cents : cents
  if (!Number.isSafeInteger(signed) || signed > 1_000_000_000_000 || signed < -1_000_000_000_000) {
    throw new Error('Amount is outside the supported range.')
  }
  return signed
}

/** Integer cents → `"-1,234.50"` (no currency symbol). */
export function formatCents(cents: number): string {
  const negative = cents < 0
  const abs = Math.abs(cents)
  const dollars = Math.trunc(abs / 100)
  const rem = abs % 100
  const grouped = dollars.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${negative ? '-' : ''}${grouped}.${String(rem).padStart(2, '0')}`
}

export function formatCurrency(cents: number, currency: string): string {
  return `${formatCents(cents)} ${currency}`
}

/** Canonical-first read of a set's personal projects (legacy fallback). */
export function personalProjectIdsOf(
  value: { personalProjectIds?: string[]; personalWorkspaceIds?: string[] } | null | undefined,
): string[] {
  if (!value) return []
  if (value.personalProjectIds !== undefined) return value.personalProjectIds
  return value.personalWorkspaceIds ?? []
}

export function monthEndLabel(iso: string): string {
  const [year, month, day] = iso.split('-').map(Number)
  const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
  return `${months[month - 1]} ${day}, ${year}`
}

/** Blocker deep-links to the existing screens (SDD §9). */
export function blockerLink(
  code: string,
  subjectKey: string,
  context: { setId: string; fiscalYear: number; asOfDate: string; propertySlugs?: Record<string, string> },
): { href: string; label: string } | null {
  const accountId = subjectKey.split(':')[0]
  const from = `${context.fiscalYear}-01-01`
  switch (code) {
    case 'COVERAGE_GAP':
    case 'ANCHOR_MISSING':
    case 'ANCHOR_CONFLICT':
    case 'ROLLFORWARD_BREAK':
      return { href: `/upload?accountId=${encodeURIComponent(accountId)}`, label: 'Import or review statements' }
    case 'UNCLASSIFIED':
    case 'TRANSFER_RESIDUAL':
      return { href: `/transactions?dateFrom=${from}&dateTo=${context.asOfDate}`, label: 'Open transactions' }
    case 'FIXED_ASSET_MISSING': {
      const slug = context.propertySlugs?.[subjectKey]
      return slug
        ? { href: `/projects/${slug}`, label: 'Open property profile' }
        : { href: '/portfolio', label: 'Open properties' }
    }
    case 'DEBT_BALANCE_MISSING':
      return { href: `/financial-statements/${context.setId}#assets-debts`, label: 'Enter a debt balance' }
    case 'SCOPE_INCOMPLETE':
    case 'MULTI_CURRENCY':
      return { href: `/financial-statements/${context.setId}#scope`, label: 'Edit the scope' }
    case 'EQUITY_DIFFERENCE':
      return { href: `/financial-statements/${context.setId}#review`, label: 'Review the difference' }
    default:
      return null
  }
}
