/** Pure types and helpers for the compact future Payee rule flow (POST /api/rules/payee). */

export const MIN_VARIANTS = 1
export const MAX_VARIANTS = 10
export const MAX_VARIANT_LENGTH = 200
export const MIN_PRIORITY = 1
export const MAX_PRIORITY = 99
export const MAX_WINDOW_DAYS = 366
export const DEFAULT_WINDOW_RADIUS_DAYS = 30

export interface PayeeRuleScope {
  accountIds: string[]
  dateFrom: string
  dateTo: string
}

export interface PayeeRulePreviewRequest {
  action: 'preview'
  draftId: string
  payeeId: string
  categoryId: string | null
  variants: string[]
  priority: number
  scope: PayeeRuleScope
}

export interface PayeeRuleSaveRequest {
  action: 'save'
  draftId: string
  payeeId: string
  categoryId: string | null
  variants: string[]
  priority: number
  scope: PayeeRuleScope
  previewHash: string
  expiresAt: string
  requestId: string
}

export interface CompetingRuleSummary {
  ruleId: string
  ruleName: string
  priority: number
  count: number
}

export interface PayeeRuleImpact {
  evaluatedCount: number
  matches: number
  wins: number
  shadowed: number
  actionChanges: number
  actionChangeByField?: unknown
  competingRules: CompetingRuleSummary[]
  competingRulesTruncated: boolean
}

export interface PayeeRulePreview {
  previewHash: string
  expiresAt: string
  ruleName: string
  payeeName: string
  categoryName: string | null
  impact: PayeeRuleImpact
}

export interface PayeeRuleSaveResult {
  ruleId: string
  replayed: boolean
  historicalRowsChanged: number
}

export function newUuid(): string {
  return globalThis.crypto.randomUUID()
}

/** Extract YYYY-MM-DD (UTC) from an ISO timestamp or date-only string. */
export function toDateOnly(value: string | undefined | null): string {
  const match = value?.match(/^(\d{4}-\d{2}-\d{2})/)
  if (match) {
    const t = Date.parse(`${match[1]}T00:00:00.000Z`)
    if (!Number.isNaN(t)) return match[1]
  }
  const parsed = value ? Date.parse(value) : Number.NaN
  if (!Number.isNaN(parsed)) return new Date(parsed).toISOString().slice(0, 10)
  return new Date().toISOString().slice(0, 10)
}

export function shiftDate(dateOnly: string, deltaDays: number): string {
  const ms = Date.parse(`${dateOnly}T00:00:00.000Z`)
  return new Date(ms + deltaDays * 86_400_000).toISOString().slice(0, 10)
}

export function defaultDateWindow(date?: string | null): { dateFrom: string; dateTo: string } {
  const center = toDateOnly(date)
  return {
    dateFrom: shiftDate(center, -DEFAULT_WINDOW_RADIUS_DAYS),
    dateTo: shiftDate(center, DEFAULT_WINDOW_RADIUS_DAYS),
  }
}

export function cleanVariants(variants: string[]): string[] {
  return variants.map(v => v.trim())
}

export function validateVariants(variants: string[]): string | null {
  if (variants.length < MIN_VARIANTS || variants.length > MAX_VARIANTS) {
    return `Enter between ${MIN_VARIANTS} and ${MAX_VARIANTS} variants.`
  }
  const trimmed = cleanVariants(variants)
  if (trimmed.some(v => v.length === 0)) return 'Each description variant must be non-blank.'
  if (trimmed.some(v => v.length > MAX_VARIANT_LENGTH)) {
    return `Each description variant must be ${MAX_VARIANT_LENGTH} characters or fewer.`
  }
  const lowered = trimmed.map(v => v.toLowerCase())
  if (new Set(lowered).size !== lowered.length) {
    return 'Description variants must be distinct (case-insensitive).'
  }
  return null
}

export function validatePriority(priorityText: string): string | null {
  const trimmed = priorityText.trim()
  if (!/^\d+$/.test(trimmed)) return `Priority must be an integer from ${MIN_PRIORITY} to ${MAX_PRIORITY}.`
  const n = Number(trimmed)
  if (!Number.isInteger(n) || n < MIN_PRIORITY || n > MAX_PRIORITY) {
    return `Priority must be between ${MIN_PRIORITY} and ${MAX_PRIORITY}.`
  }
  return null
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function validateScope(scope: PayeeRuleScope): string | null {
  if (scope.accountIds.length < 1 || scope.accountIds.some(id => !id.trim())) {
    return 'Choose a preview account.'
  }
  if (!DATE_RE.test(scope.dateFrom) || !DATE_RE.test(scope.dateTo)
    || Number.isNaN(Date.parse(`${scope.dateFrom}T00:00:00Z`))
    || Number.isNaN(Date.parse(`${scope.dateTo}T00:00:00Z`))) {
    return 'Choose valid preview start and end dates.'
  }
  if (scope.dateFrom > scope.dateTo) return 'Preview start date must be on or before end date.'
  const days = (Date.parse(`${scope.dateTo}T00:00:00Z`) - Date.parse(`${scope.dateFrom}T00:00:00Z`)) / 86_400_000 + 1
  if (days > MAX_WINDOW_DAYS) return `Preview date window must be at most ${MAX_WINDOW_DAYS} days.`
  return null
}

export function buildPreviewRequest(input: {
  draftId: string
  payeeId: string
  categoryId: string | null
  variants: string[]
  priorityText: string
  scope: PayeeRuleScope
}): PayeeRulePreviewRequest {
  return {
    action: 'preview',
    draftId: input.draftId,
    payeeId: input.payeeId,
    categoryId: input.categoryId,
    variants: cleanVariants(input.variants),
    priority: Number(input.priorityText.trim()),
    scope: {
      accountIds: [...input.scope.accountIds],
      dateFrom: input.scope.dateFrom,
      dateTo: input.scope.dateTo,
    },
  }
}

export function buildSaveRequest(
  preview: PayeeRulePreviewRequest,
  result: Pick<PayeeRulePreview, 'previewHash' | 'expiresAt'>,
  requestId: string,
): PayeeRuleSaveRequest {
  return {
    action: 'save',
    draftId: preview.draftId,
    payeeId: preview.payeeId,
    categoryId: preview.categoryId,
    variants: [...preview.variants],
    priority: preview.priority,
    scope: {
      accountIds: [...preview.scope.accountIds],
      dateFrom: preview.scope.dateFrom,
      dateTo: preview.scope.dateTo,
    },
    previewHash: result.previewHash,
    expiresAt: result.expiresAt,
    requestId,
  }
}

export function isPreviewExpired(expiresAt: string, now = Date.now()): boolean {
  const t = Date.parse(expiresAt)
  return Number.isNaN(t) || t <= now
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

/** Accept the documented top-level JSON (or a { data: ... } envelope) safely. */
export function parsePreviewResponse(raw: unknown): PayeeRulePreview | null {
  const obj = isRecord(raw) && 'previewHash' in raw ? raw : (isRecord(raw) && isRecord(raw.data) ? raw.data : null)
  if (!obj || typeof obj.previewHash !== 'string' || typeof obj.expiresAt !== 'string') return null
  if (typeof obj.ruleName !== 'string' || typeof obj.payeeName !== 'string') return null
  if (obj.categoryName !== null && typeof obj.categoryName !== 'string') return null
  const imp = obj.impact
  if (!isRecord(imp)) return null
  const nums = ['evaluatedCount', 'matches', 'wins', 'shadowed', 'actionChanges'] as const
  if (!nums.every(k => isFiniteNumber(imp[k]))) return null
  const competing = Array.isArray(imp.competingRules) ? imp.competingRules : []
  const competingRules: CompetingRuleSummary[] = competing.flatMap(item => {
    if (!isRecord(item) || typeof item.ruleId !== 'string' || typeof item.ruleName !== 'string'
      || !isFiniteNumber(item.priority) || !isFiniteNumber(item.count)) return []
    return [{ ruleId: item.ruleId, ruleName: item.ruleName, priority: item.priority, count: item.count }]
  })
  return {
    previewHash: obj.previewHash,
    expiresAt: obj.expiresAt,
    ruleName: obj.ruleName,
    payeeName: obj.payeeName,
    categoryName: obj.categoryName,
    impact: {
      evaluatedCount: imp.evaluatedCount as number,
      matches: imp.matches as number,
      wins: imp.wins as number,
      shadowed: imp.shadowed as number,
      actionChanges: imp.actionChanges as number,
      actionChangeByField: imp.actionChangeByField,
      competingRules,
      competingRulesTruncated: Boolean(imp.competingRulesTruncated),
    },
  }
}

export function parseSaveResponse(raw: unknown): PayeeRuleSaveResult | null {
  const obj = isRecord(raw) && 'ruleId' in raw ? raw : (isRecord(raw) && isRecord(raw.data) ? raw.data : null)
  if (!obj || typeof obj.ruleId !== 'string' || !obj.ruleId || typeof obj.replayed !== 'boolean' || obj.historicalRowsChanged !== 0) return null
  return {
    ruleId: obj.ruleId,
    replayed: obj.replayed,
    historicalRowsChanged: obj.historicalRowsChanged,
  }
}

export function formatActionChangeFields(value: unknown): string | null {
  if (!isRecord(value)) return null
  const names: Record<string, string> = {
    categoryName: 'Category label', categoryId: 'Category', payeeId: 'Payee',
    projectId: 'Assignment', notes: 'Notes', addTags: 'Tags',
  }
  const parts = Object.entries(value)
    .filter(([, v]) => isFiniteNumber(v) && v !== 0)
    .map(([k, v]) => `${names[k] ?? k}: ${v as number}`)
  return parts.length ? parts.join(', ') : null
}
