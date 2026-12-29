/**
 * F2 CSV extraction evidence: declared preamble facts + currency.
 * Fail-closed: any ambiguous declaration sets `ambiguous`, which the
 * caller folds into `extractionVerified: false`. Declared facts are
 * side-aware (absent = null, never zero); conflicting duplicates -> null.
 * Currency conflicts report `INVALID:EUR,USD` (CONFLICTING_CURRENCY_PREFIX).
 */
import { parseAmount } from '../amount'
import { detectDateFormat, parseDateStructured } from '../date-format'
import { normalizeHeaderCell } from '../csv-structure'
import { money } from '@/lib/money'

export interface CsvExtraction {
  inputCount: number; unreadableCount: number; extractionVerified: boolean; ordinals: number[]
  declaredPeriodStart: string | null; declaredPeriodEnd: string | null
  declaredOpeningBalance: number | null; declaredClosingBalance: number | null
  declaredCredits: number | null; declaredDebits: number | null; declaredCurrency: string | null
  delimiter: string; dateFormat: string; headerIndex: number
}
export const CONFLICTING_CURRENCY_PREFIX = 'INVALID:' as const
export type CsvDeclaredFacts = Pick<CsvExtraction,
  'declaredPeriodStart' | 'declaredPeriodEnd' | 'declaredOpeningBalance' |
  'declaredClosingBalance' | 'declaredCredits' | 'declaredDebits' | 'declaredCurrency'> & { ambiguous: boolean }
/** Exact cent check via Decimal — no tolerance, valid at any magnitude. */
export function amountHasUnsupportedPrecision(amount: number): boolean {
  return !Number.isFinite(amount) || !money(amount).times(100).isInteger()
}
/** True when the shared date registry reads exactly one date from the value. */
export function isDateValueUnambiguous(raw: string): boolean {
  if (!raw?.trim()) return false
  const detection = detectDateFormat([raw])
  return detection.format !== null && !detection.ambiguous
}

// Match the whole token before consulting the date registry. In particular
// 2024/01/31 must never be read as the trailing two-digit-year date 24/01/31.
const MONTH = '(?:jan|feb|mar|mär|apr|mai|may|jun|jul|aug|sep|okt|oct|nov|dez|dec)[a-zäöü]*'
const DAY = '\\d{1,2}(?:st|nd|rd|th)?'
const DATE_TOKEN_RE = new RegExp(
  `\\b(?:\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{8}|\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{2,4}|` +
  `(?:${DAY}[-.,/\\s]+${MONTH}|${MONTH}[-.,/\\s]+${DAY})[-.,/\\s]+\\d{2,4})\\b`, 'gi')
interface RowDates { valid: { raw: string; iso: string }[]; invalid: number }
function rowDates(row: string[]): RowDates {
  const valid: RowDates['valid'] = []
  let invalid = 0
  for (const cell of row) {
    for (const token of (cell ?? '').match(DATE_TOKEN_RE) ?? []) {
      const parsed = parseDateStructured(token)
      if (parsed) valid.push({ raw: token, iso: parsed.toISOString().slice(0, 10) })
      else invalid++
    }
  }
  return { valid, invalid }
}
// The import parser intentionally tolerates loose grouping. Evidence cannot
// distinguish a lone comma plus three digits from a sub-cent decimal.
export function hasClearAmountFormat(raw: string): boolean {
  const digits = raw.trim().replace(/^[($€£+\s-]+|[)$€£\s-]+$/g, '')
  return /^\d+(?:[.,]\d{1,2})?$/.test(digits) ||
    /^\d{1,3}(?:,\d{3})+\.\d{1,2}$/.test(digits) ||
    /^\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(digits) ||
    /^\d{1,3}([.,])\d{3}(?:\1\d{3})+$/.test(digits) ||
    /^\d{1,3}(?:['\s]\d{3})+(?:[.,]\d{1,2})?$/.test(digits)
}
interface RowAmount { count: number; value: number | null; whole: number; unclear: boolean }
function rowAmount(row: string[]): RowAmount {
  const values: number[] = []
  let whole = 0, unclear = false
  for (const cell of row) {
    const trimmed = cell?.trim() ?? ''
    if (!trimmed || parseDateStructured(trimmed) !== null) continue
    const amount = parseAmount(trimmed, false)
    if (amount !== null) {
      whole++
      values.push(amount)
      if (!hasClearAmountFormat(trimmed)) unclear = true
      continue
    }
    const cleaned = trimmed.replace(DATE_TOKEN_RE, ' ')
    for (const match of cleaned.match(/\(?-?[$€£]?\s?\d(?:[\d'.,]*\d)?\)?-?/g) ?? []) {
      const amount = parseAmount(match.trim(), false)
      if (amount === null) continue
      values.push(amount)
      if (!hasClearAmountFormat(match)) unclear = true
    }
  }
  return { count: values.length, whole, value: values.length === 1 ? values[0] : null, unclear }
}

const has = (label: string, ...needles: string[]) => needles.some((n) => label.includes(n))
const isOpening = (l: string) => has(l, 'beginning balance', 'opening balance', 'initial balance', 'previous balance', 'starting balance', 'balance brought forward', 'anfangsbestand', 'anfangssaldo', 'eroffnungsbestand', 'eroffnungssaldo', 'offnungsbestand', 'offnungssaldo') || /\bbalance\s+(beginning|opening)\b/.test(l)
const isClosing = (l: string) => has(l, 'ending balance', 'closing balance', 'end balance', 'final balance', 'new balance', 'schlussbestand', 'schlusssaldo', 'endsaldo', 'endbestand') || /\bbalance\s+(ending|closing)\b/.test(l)
const isCredits = (l: string) => /\btotals?\s+(credits?|deposits?|gutschriften)\b/.test(l) || /\b(credits?|deposits?)\s+totals?\b/.test(l)
const isDebits = (l: string) => /\btotals?\s+(debits?|withdrawals?|lastschriften)\b/.test(l) || /\b(debits?|withdrawals?)\s+totals?\b/.test(l)
const isPeriod = (l: string) => /\b(period|statement from)\b/.test(l) || l.includes('abrechnungszeitraum')
const isCurrencyLabel = (l: string) => has(l, 'currency', 'waehrung', 'wahrung', 'devise')
type DeclaredKind = 'opening' | 'closing' | 'credits' | 'debits' | 'period' | null
function declaredKind(label: string): DeclaredKind {
  if (isOpening(label)) return 'opening'
  if (isClosing(label)) return 'closing'
  if (isCredits(label)) return 'credits'
  if (isDebits(label)) return 'debits'
  return isPeriod(label) ? 'period' : null
}
const SUPPORTED_CURRENCIES = typeof Intl.supportedValuesOf === 'function'
  ? new Set(Intl.supportedValuesOf('currency'))
  : new Set<string>()
// Bare $/£ do not identify one currency ($ can be USD/CAD/AUD/…; £ is used by
// several pounds), so a symbol is confirmable only when the same file explicitly
// declares one currency that uses it. € retains its existing EUR mapping.
const SYMBOL_CURRENCIES: Record<string, ReadonlySet<string>> = {
  '€': new Set(['EUR']),
  '£': new Set(['GBP']),
  '$': new Set(['AUD', 'CAD', 'HKD', 'MXN', 'NZD', 'SGD', 'USD']),
}
const AMOUNT_WORDS = new Set(['amount', 'amounts', 'betrag', 'balance', 'balances', 'saldo', 'currency', 'waehrung', 'wahrung'])
const SPLIT_WORDS = new Set(['debit', 'debits', 'credit', 'credits'])
function scanCurrencies(
  preamble: string[][],
  headers: string[],
  rows: string[][],
  amountColumns: number[],
): { codes: Set<string>; invalid: boolean } {
  const codes = new Set<string>()
  const symbols = new Set<string>()
  let invalid = false
  const addLabelled = (token: string) => {
    const code = token.toUpperCase()
    if (SUPPORTED_CURRENCIES.has(code)) codes.add(code)
    else invalid = true
  }
  for (const [index, header] of headers.entries()) {
    const raw = header.trim()
    if (!raw) continue
    if (/^[A-Za-z]{3}$/.test(raw)) {
      if (SUPPORTED_CURRENCIES.has(raw.toUpperCase())) codes.add(raw.toUpperCase())
      continue
    }
    const words = raw.split(/[^A-Za-z]+/).filter(Boolean)
    // Mapped money columns can have bank-specific labels (e.g. "Paid out CAD").
    // Inspect both split headers even if only one side has populated rows.
    const mappedAmount = amountColumns.includes(index)
    const bracketed = new Set(Array.from(raw.matchAll(/[\[(]\s*([A-Za-z]{3})\s*[\])]/g), m => m[1]))
    words.forEach((word, i) => {
      if (word.length !== 3) return
      const code = word.toUpperCase()
      const prev = words[i - 1]?.toLowerCase()
      const label = prev === 'in' ? words[i - 2]?.toLowerCase() : prev
      const next = words[i + 1]?.toLowerCase()
      // On mapped columns, an explicit but unsupported code must not let a
      // second declaration confirm the file. Ignore common field qualifiers.
      const followsLabel = AMOUNT_WORDS.has(label) || (mappedAmount && SPLIT_WORDS.has(label))
      const labelledCode = followsLabel && word === code && !['AMT', 'NET', 'OUT'].includes(code)
      if (mappedAmount && (bracketed.has(word) || labelledCode)) {
        addLabelled(word)
        return
      }
      if (!SUPPORTED_CURRENCIES.has(code)) return
      if (bracketed.has(word) || followsLabel) {
        codes.add(code)
        return
      }
      // ISO 4217 also contains ordinary words in headers such as "ALL DEBITS"
      // and "Top up". An explicit (ALL) or (TOP) still counts above.
      if (code === 'ALL' && (word !== code || next === 'debits' || next === 'credits')) return
      if (code === 'TOP' && next === 'up') return
      if (mappedAmount || AMOUNT_WORDS.has(next)) codes.add(code)
    })
  }
  for (const row of preamble) {
    const raw = row.join(' ')
    const label = normalizeHeaderCell(raw)
    if (declaredKind(label) || isCurrencyLabel(label)) {
      for (const symbol of raw.match(/[$€£]/g) ?? []) symbols.add(symbol)
      for (const token of raw.match(/\b[A-Za-z]{3}\b/g) ?? []) {
        if (SUPPORTED_CURRENCIES.has(token.toUpperCase()) && token.toLowerCase() !== 'all') codes.add(token.toUpperCase())
      }
    }
    if (isCurrencyLabel(label)) {
      const tokens = raw.match(/\b[A-Za-z]{3}\b/g) ?? []
      if (tokens.length === 0) invalid = true
      for (const token of tokens) addLabelled(token)
      continue
    }
    if (!has(label, 'account', 'konto', 'balance', 'saldo', 'betrag', 'amount', 'statement', 'auszug', 'abrechnung')) continue
    const match = raw.match(/\bin\s+([a-z]{3})\b/i) ?? raw.match(/\b([a-z]{3})\s+(?:account|konto)\b/i)
    if (match) addLabelled(match[1])
  }
  headers.forEach((header, idx) => {
    const tokens = normalizeHeaderCell(header).split(/[^a-z0-9]+/)
    if (!tokens.some(t => ['currency', 'currencies', 'waehrung', 'wahrung', 'devise', 'ccy', 'curr'].includes(t))) return
    for (const row of rows) {
      const value = row[idx]?.trim() ?? ''
      if (/^[A-Za-z]{3}$/.test(value)) addLabelled(value)
      else if (value) invalid = true
    }
  })
  // Only inspect monetary columns: a symbol in a memo is not a declaration.
  for (const i of amountColumns) {
    for (const symbol of headers[i]?.match(/[$€£]/g) ?? []) symbols.add(symbol)
    for (const row of rows) for (const symbol of row[i]?.match(/[$€£]/g) ?? []) symbols.add(symbol)
  }
  const explicitCodes = new Set(codes)
  if (symbols.size > 0) {
    if (explicitCodes.size === 1) {
      const code = [...explicitCodes][0]
      for (const symbol of symbols) {
        if (SYMBOL_CURRENCIES[symbol]?.has(code)) continue
        invalid = true
        if (symbol === '€') codes.add('EUR')
        else if (symbol === '£') codes.add('GBP')
      }
    } else if (explicitCodes.size > 1) {
      invalid = true
    } else {
      if (symbols.has('€')) codes.add('EUR')
      if (symbols.size > 1) codes.add('MIXED')
      if (symbols.has('$') || symbols.has('£')) invalid = true
    }
  }
  return { codes, invalid }
}

export function extractDeclaredFacts(preamble: string[][], headers: string[], rows: string[][], amountColumns: number[] = []): CsvDeclaredFacts {
  let ambiguous = false
  const amountsSeen = new Map<string, Set<number>>()
  const datesSeen = new Map<string, Set<string>>()
  const addSeen = <T>(map: Map<string, Set<T>>, field: string, value: T) => {
    const seen = map.get(field) ?? new Set<T>()
    seen.add(value)
    map.set(field, seen)
  }
  const addAmount = (field: string, value: number) => {
    if (amountHasUnsupportedPrecision(value)) ambiguous = true
    addSeen(amountsSeen, field, value)
  }
  const addDate = (field: string, iso: string) => addSeen(datesSeen, field, iso)
  for (const row of preamble) {
    const cells = row.map((c) => c?.trim() ?? '').filter(Boolean)
    const label = normalizeHeaderCell(row.join(' '))
    const kind = declaredKind(label)
    const dates = rowDates(row)
    const amounts = rowAmount(row)
    const firstIsDate = cells.length > 0 && parseDateStructured(cells[0]) !== null
    const hasWholeDate = cells.some((c) => parseDateStructured(c) !== null)
    const cleanBalance = (kind === 'opening' || kind === 'closing') && !firstIsDate && amounts.whole === 1 && dates.valid.length <= 1 && dates.invalid === 0
    const cleanPeriod = kind === 'period' && amounts.whole === 0
    const shape = cells.length >= 2 && amounts.whole > 0 && (firstIsDate || (hasWholeDate && !cleanBalance && !cleanPeriod))
    const structured = kind === null && cells.length >= 3 && (amounts.whole > 0 || hasWholeDate)
    if (shape || structured || (kind === null && amounts.count > 0 &&
        (dates.valid.length || dates.invalid || /\b(balance|saldo|totals?)\b/.test(label)))) {
      ambiguous = true
      continue
    }
    if (kind === 'opening' || kind === 'closing' || kind === 'credits' || kind === 'debits') {
      if (amounts.unclear) ambiguous = true
      if (amounts.count !== 1) ambiguous = true
      else addAmount(kind, amounts.value!)
      if (kind === 'opening' || kind === 'closing') {
        if (dates.invalid > 0 || dates.valid.length > 1) ambiguous = true
        else if (dates.valid.length === 1) {
          if (!isDateValueUnambiguous(dates.valid[0].raw)) ambiguous = true
          addDate(kind === 'opening' ? 'start' : 'end', dates.valid[0].iso)
        }
      } else if (dates.invalid > 0) ambiguous = true
      continue
    }
    if (kind === 'period') {
      if (dates.invalid > 0 || dates.valid.length !== 2) ambiguous = true
      else for (const [field, token] of [['start', dates.valid[0]], ['end', dates.valid[1]]] as const) {
        if (!isDateValueUnambiguous(token.raw)) ambiguous = true
        addDate(field, token.iso)
      }
    }
  }
  const { codes, invalid } = scanCurrencies(preamble, headers, rows, amountColumns)
  if (invalid) ambiguous = true
  let declaredCurrency: string | null = null
  if (codes.size === 1) declaredCurrency = [...codes][0]
  else if (codes.size > 1) {
    declaredCurrency = `${CONFLICTING_CURRENCY_PREFIX}${[...codes].sort().join(',')}`
    ambiguous = true
  }
  const resolve = <T>(map: Map<string, Set<T>>, field: string): T | null => {
    const seen = map.get(field)
    if (!seen || seen.size === 0) return null
    if (seen.size > 1) { ambiguous = true; return null }
    return [...seen][0]
  }
  const declaredPeriodStart = resolve(datesSeen, 'start')
  const declaredPeriodEnd = resolve(datesSeen, 'end')
  if (declaredPeriodStart !== null && declaredPeriodEnd !== null && declaredPeriodEnd < declaredPeriodStart) ambiguous = true
  return {
    declaredPeriodStart,
    declaredPeriodEnd,
    declaredOpeningBalance: resolve(amountsSeen, 'opening'),
    declaredClosingBalance: resolve(amountsSeen, 'closing'),
    declaredCredits: resolve(amountsSeen, 'credits'),
    declaredDebits: resolve(amountsSeen, 'debits'),
    declaredCurrency,
    ambiguous,
  }
}
