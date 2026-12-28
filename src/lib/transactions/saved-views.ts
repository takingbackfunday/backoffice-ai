import { parseCalendarDateRange } from './query'

/**
 * Saved transaction views (R1b) — zero migration.
 *
 * Views live in `UserPreference.data.transactionViews` and capture only the
 * URL-backed `/transactions` filters (`accountId`, `categoryId`,
 * `categoryGroupId`, canonical `projectId`, and either one of the five
 * rolling date presets XOR a fixed `dateFrom`/`dateTo`). Non-URL column
 * filters (search text, description, amounts, notes, payee) are deliberately
 * not captured. Applying a view replaces the whole filter set, so the
 * reopened conditions are exactly the saved ones — never a widening.
 *
 * Scope is fail-closed: a view referencing an account / project / category /
 * category group that no longer belongs to the owner must not be applied
 * (see `validateTransactionViewScope`); the server re-checks ownership when
 * the views are persisted through `/api/preferences`.
 */

export const MAX_TRANSACTION_VIEWS = 20

export const DATE_PRESETS = ['this-month', 'last-month', 'last-3-months', 'last-6-months', 'ytd'] as const
export type DatePreset = (typeof DATE_PRESETS)[number]

export const DATE_PRESET_LABELS: Record<DatePreset, string> = {
  'this-month': 'This month',
  'last-month': 'Last month',
  'last-3-months': 'Last 3 months',
  'last-6-months': 'Last 6 months',
  ytd: 'Year to date',
}

/** The `projectId` sentinel for "no project assigned" (see transaction-project-scope.ts). */
export const UNASSIGNED_PROJECT_ID = 'unassigned'

export interface TransactionViewFilters {
  accountId?: string
  categoryId?: string
  categoryGroupId?: string
  /** Canonical project id, or the `unassigned` sentinel. Never the legacy spelling. */
  projectId?: string
  /** Rolling preset; mutually exclusive with fixed `dateFrom`/`dateTo`. */
  datePreset?: DatePreset
  /** Fixed strict `YYYY-MM-DD` bounds; mutually exclusive with `datePreset`. */
  dateFrom?: string
  dateTo?: string
}

export interface TransactionView {
  id: string
  name: string
  filters: TransactionViewFilters
  createdAt: string
}

export type TransactionViewsResult =
  | { ok: true; views: TransactionView[] }
  | { ok: false; error: string }

export type TransactionViewResult =
  | { ok: true; view: TransactionView }
  | { ok: false; error: string }

export type MissingScopeKind = 'account' | 'project' | 'category' | 'categoryGroup'

export const MISSING_SCOPE_LABELS: Record<MissingScopeKind, string> = {
  account: 'account',
  project: 'project',
  category: 'category',
  categoryGroup: 'category group',
}

export interface TransactionViewScope {
  accountIds: ReadonlySet<string>
  projectIds: ReadonlySet<string>
  categoryIds: ReadonlySet<string>
  categoryGroupIds: ReadonlySet<string>
}

/** The live, URL-backed filter state of `/transactions` that a view may capture. */
export interface CurrentTransactionViewInput {
  accountId?: string | null
  categoryId?: string | null
  categoryGroupId?: string | null
  projectId?: string | null
  datePreset?: DatePreset | null
  dateFrom?: string | null
  dateTo?: string | null
}

const MAX_VIEW_NAME_LENGTH = 60
const MAX_ID_LENGTH = 128
const VIEW_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/
const FILTER_KEYS = new Set(['accountId', 'categoryId', 'categoryGroupId', 'projectId', 'datePreset', 'dateFrom', 'dateTo'])
const ID_FILTER_KEYS = ['accountId', 'categoryId', 'categoryGroupId', 'projectId'] as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function trimmedId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_ID_LENGTH || CONTROL_CHARS.test(trimmed)) return null
  return trimmed
}

function normalizeFilters(raw: unknown): TransactionViewFilters | { error: string } {
  if (!isRecord(raw)) return { error: 'A saved view must include its filters.' }
  for (const key of Object.keys(raw)) {
    if (!FILTER_KEYS.has(key)) return { error: `Saved views cannot store the “${key}” filter.` }
  }

  const filters: TransactionViewFilters = {}
  for (const key of ID_FILTER_KEYS) {
    const value = raw[key]
    if (value === undefined) continue
    const id = trimmedId(value)
    if (!id) return { error: `A saved view has an invalid ${key} filter.` }
    filters[key] = id
  }

  const preset = raw.datePreset
  if (preset !== undefined) {
    if (typeof preset !== 'string' || !(DATE_PRESETS as readonly string[]).includes(preset)) {
      return { error: 'A saved view has an invalid date preset.' }
    }
    filters.datePreset = preset as DatePreset
  }

  for (const key of ['dateFrom', 'dateTo'] as const) {
    const value = raw[key]
    if (value === undefined) continue
    const trimmed = typeof value === 'string' ? value.trim() : null
    if (!trimmed) return { error: `A saved view has an invalid ${key} date.` }
    filters[key] = trimmed
  }

  // Rolling presets XOR fixed dates — never both, so a stored view can never
  // be ambiguous between "roll forward" and "stay fixed" (PRD R1).
  if (filters.datePreset && (filters.dateFrom || filters.dateTo)) {
    return { error: 'A saved view cannot combine a date preset with fixed dates.' }
  }
  const range = parseCalendarDateRange(filters.dateFrom, filters.dateTo)
  if (!range.ok) return { error: 'A saved view has an invalid date range.' }
  if (Object.keys(filters).length === 0) {
    return { error: 'A saved view must include at least one filter.' }
  }
  return filters
}

function normalizeView(raw: unknown): TransactionView | { error: string } {
  if (!isRecord(raw)) return { error: 'A saved view must be an object.' }
  for (const key of Object.keys(raw)) {
    if (!['id', 'name', 'filters', 'createdAt'].includes(key)) {
      return { error: `A saved view has an unexpected “${key}” field.` }
    }
  }
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!VIEW_ID_PATTERN.test(id)) return { error: 'A saved view has an invalid id.' }
  if (typeof raw.name !== 'string' || CONTROL_CHARS.test(raw.name)) {
    return { error: 'A saved view name is invalid.' }
  }
  const name = raw.name.trim()
  if (!name || name.length > MAX_VIEW_NAME_LENGTH) {
    return { error: `A saved view name must be 1–${MAX_VIEW_NAME_LENGTH} characters.` }
  }
  if (typeof raw.createdAt !== 'string' || !raw.createdAt.trim() || Number.isNaN(Date.parse(raw.createdAt))) {
    return { error: 'A saved view has an invalid creation date.' }
  }
  const filters = normalizeFilters(raw.filters)
  if ('error' in filters) return filters
  return { id, name, filters, createdAt: raw.createdAt.trim() }
}

/**
 * Strict validation for a `transactionViews` payload being persisted.
 * Returns normalized (trimmed, canonical-key-ordered) views, or the first
 * failure — callers must reject the write rather than store a partial list.
 */
export function validateTransactionViews(value: unknown): TransactionViewsResult {
  if (!Array.isArray(value)) return { ok: false, error: 'Saved views must be a list.' }
  if (value.length > MAX_TRANSACTION_VIEWS) {
    return { ok: false, error: `You can save up to ${MAX_TRANSACTION_VIEWS} views. Delete one first.` }
  }
  const views: TransactionView[] = []
  const seenIds = new Set<string>()
  const seenNames = new Set<string>()
  for (const entry of value) {
    const view = normalizeView(entry)
    if ('error' in view) return { ok: false, error: view.error }
    if (seenIds.has(view.id)) return { ok: false, error: 'Saved views must have unique ids.' }
    const nameKey = view.name.toLowerCase()
    if (seenNames.has(nameKey)) return { ok: false, error: `A saved view named “${view.name}” already exists.` }
    seenIds.add(view.id)
    seenNames.add(nameKey)
    views.push(view)
  }
  return { ok: true, views }
}

/**
 * Defensive parse of already-stored views (SSR / GET responses): malformed
 * entries are dropped — never offered for applying — and the list is capped
 * and de-duplicated (first entry wins). Never throws.
 */
export function parseStoredTransactionViews(value: unknown): TransactionView[] {
  if (!Array.isArray(value)) return []
  const views: TransactionView[] = []
  const seenIds = new Set<string>()
  const seenNames = new Set<string>()
  for (const entry of value) {
    if (views.length >= MAX_TRANSACTION_VIEWS) break
    const view = normalizeView(entry)
    if ('error' in view) continue
    if (seenIds.has(view.id) || seenNames.has(view.name.toLowerCase())) continue
    seenIds.add(view.id)
    seenNames.add(view.name.toLowerCase())
    views.push(view)
  }
  return views
}

/** URL-backed filters to capture from live `/transactions` state (preset XOR fixed dates). */
export function captureTransactionViewFilters(current: CurrentTransactionViewInput): TransactionViewFilters {
  const filters: TransactionViewFilters = {}
  for (const key of ID_FILTER_KEYS) {
    const id = trimmedId(current[key])
    if (id) filters[key] = id
  }
  if (current.datePreset && (DATE_PRESETS as readonly string[]).includes(current.datePreset)) {
    filters.datePreset = current.datePreset
  } else {
    const dateFrom = typeof current.dateFrom === 'string' ? current.dateFrom.trim() : ''
    const dateTo = typeof current.dateTo === 'string' ? current.dateTo.trim() : ''
    if (dateFrom) filters.dateFrom = dateFrom
    if (dateTo) filters.dateTo = dateTo
  }
  return filters
}

/** Build one validated view from the current URL-backed filters. */
export function buildTransactionView(
  name: string,
  current: CurrentTransactionViewInput,
  id: string,
  createdAt: string,
): TransactionViewResult {
  if (typeof name !== 'string' || CONTROL_CHARS.test(name)) return { ok: false, error: 'Choose a name for this view.' }
  const filters = captureTransactionViewFilters(current)
  if (Object.keys(filters).length === 0) {
    return { ok: false, error: 'Apply at least one filter (account, category, category group, project, or date) before saving a view.' }
  }
  const view = normalizeView({ id, name, filters, createdAt })
  return 'error' in view ? { ok: false, error: view.error } : { ok: true, view }
}

/** Append a view, re-validating the whole list (cap, unique id/name). */
export function addTransactionView(existing: readonly TransactionView[], candidate: TransactionView): TransactionViewsResult {
  return validateTransactionViews([...existing, candidate])
}

/** Remove a view by id (delete-only in v1 — there is no rename/edit flow). */
export function removeTransactionView(existing: readonly TransactionView[], id: string): TransactionView[] {
  return existing.filter((view) => view.id !== id)
}

/**
 * Resolve a rolling preset against `now` (local calendar days, matching the
 * date filter header): presets end at the current month-end, except
 * `last-month`, which ends on the previous month's last day.
 */
export function resolveDatePreset(preset: DatePreset, now: Date = new Date()): { dateFrom: string; dateTo: string } {
  const pad = (n: number) => String(n).padStart(2, '0')
  const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  let from: Date
  const to = new Date(now.getFullYear(), now.getMonth() + 1, 0)
  switch (preset) {
    case 'this-month': from = new Date(now.getFullYear(), now.getMonth(), 1); break
    case 'last-month':
      from = new Date(now.getFullYear(), now.getMonth() - 1, 1)
      to.setFullYear(now.getFullYear()); to.setMonth(now.getMonth()); to.setDate(0)
      break
    case 'last-3-months': from = new Date(now.getFullYear(), now.getMonth() - 2, 1); break
    case 'last-6-months': from = new Date(now.getFullYear(), now.getMonth() - 5, 1); break
    case 'ytd': from = new Date(now.getFullYear(), 0, 1); break
  }
  return { dateFrom: fmt(from!), dateTo: fmt(to) }
}

/** Fixed dates verbatim, or a preset rolled forward to `now`. */
export function resolveTransactionViewDates(
  filters: TransactionViewFilters,
  now: Date = new Date(),
): { dateFrom: string; dateTo: string } {
  if (filters.datePreset) return resolveDatePreset(filters.datePreset, now)
  return { dateFrom: filters.dateFrom ?? '', dateTo: filters.dateTo ?? '' }
}

/**
 * Fail-closed scope check: every id referenced by the view must still belong
 * to the owner (`unassigned` is a sentinel, not an owned row). A missing
 * kind blocks applying the view entirely — it is never dropped silently,
 * which would widen the result toward all transactions.
 */
export function validateTransactionViewScope(
  view: TransactionView,
  scope: TransactionViewScope,
): { ok: true } | { ok: false; missing: MissingScopeKind[] } {
  const { filters } = view
  const missing: MissingScopeKind[] = []
  if (filters.accountId && !scope.accountIds.has(filters.accountId)) missing.push('account')
  if (filters.projectId && filters.projectId !== UNASSIGNED_PROJECT_ID && !scope.projectIds.has(filters.projectId)) missing.push('project')
  if (filters.categoryId && !scope.categoryIds.has(filters.categoryId)) missing.push('category')
  if (filters.categoryGroupId && !scope.categoryGroupIds.has(filters.categoryGroupId)) missing.push('categoryGroup')
  return missing.length ? { ok: false, missing } : { ok: true }
}

/** Every owned-row id referenced by `views`, for the server ownership check on save. */
export function collectTransactionViewScopeIds(views: readonly TransactionView[]): {
  accountIds: string[]
  projectIds: string[]
  categoryIds: string[]
  categoryGroupIds: string[]
} {
  const collect = (pick: (filters: TransactionViewFilters) => string | undefined) => {
    const seen = new Set<string>()
    for (const view of views) {
      const id = pick(view.filters)
      if (id) seen.add(id)
    }
    return [...seen]
  }
  return {
    accountIds: collect((f) => f.accountId),
    projectIds: collect((f) => (f.projectId && f.projectId !== UNASSIGNED_PROJECT_ID ? f.projectId : undefined)),
    categoryIds: collect((f) => f.categoryId),
    categoryGroupIds: collect((f) => f.categoryGroupId),
  }
}

export interface TransactionViewSummaryLabels {
  account?: string
  category?: string
  categoryGroup?: string
  project?: string
  unassignedLabel?: string
}

/** Human-readable saved conditions, e.g. `["Last month", "Unassigned"]`. */
export function summarizeTransactionView(
  filters: TransactionViewFilters,
  labels: TransactionViewSummaryLabels = {},
): string[] {
  const parts: string[] = []
  if (filters.datePreset) {
    parts.push(DATE_PRESET_LABELS[filters.datePreset])
  } else if (filters.dateFrom && filters.dateTo) {
    parts.push(`${filters.dateFrom} – ${filters.dateTo}`)
  } else if (filters.dateFrom) {
    parts.push(`From ${filters.dateFrom}`)
  } else if (filters.dateTo) {
    parts.push(`To ${filters.dateTo}`)
  }
  if (filters.accountId) parts.push(labels.account ?? 'Account')
  if (filters.categoryId) parts.push(labels.category ?? 'Category')
  if (filters.categoryGroupId) parts.push(labels.categoryGroup ?? 'Category group')
  if (filters.projectId) {
    parts.push(
      filters.projectId === UNASSIGNED_PROJECT_ID
        ? (labels.unassignedLabel ?? 'Unassigned')
        : (labels.project ?? 'Project'),
    )
  }
  return parts
}

/** Exact condition equality (a rolling preset never equals its current fixed expansion). */
export function transactionViewFiltersEqual(a: TransactionViewFilters, b: TransactionViewFilters): boolean {
  const keys: (keyof TransactionViewFilters)[] = ['accountId', 'categoryId', 'categoryGroupId', 'projectId', 'datePreset', 'dateFrom', 'dateTo']
  return keys.every((key) => a[key] === b[key])
}
