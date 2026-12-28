import { fmtMoney, money, sum, type Money } from '@/lib/money'
import type { BankFact, CheckInput, CheckLine, LedgerFact, StatementCheck, StatementFact } from './check'
import { OBSERVED_SCOPE_LIMIT } from './check'
import { deriveCompleteness } from './policy'

/** One active delivery at a time. Never infer statement dates from the ledger. */
export function statementScope({ start, end, lines }: Pick<CheckInput, 'start' | 'end' | 'lines'>) {
  if (start && end) return { from: start, to: end }
  let from: string | null = null, to: string | null = null
  for (const { date } of lines) {
    if (!from || date < from) from = date
    if (!to || date > to) to = date
  }
  return { from, to }
}

function validDay(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const date = new Date(`${day}T00:00:00Z`)
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === day
}

const exact = (amount: string) => /^[+-]?\d+(?:\.\d{1,2})?$/.test(amount)
const valid = (row: BankFact) => validDay(row.date) && exact(row.amount)
const equal = (a: BankFact, b: BankFact) => a.date === b.date && valid(a) && valid(b) && money(a.amount).eq(b.amount)
const key = (row: BankFact) => `${row.date}:${exact(row.amount) ? fmtMoney(row.amount) : row.amount}`
const identity = (row: Pick<CheckLine, 'bankHash' | 'occurrence'>) => `${row.bankHash}:${row.occurrence}`
const linked = (row: CheckLine) => row.outcome === 'INSERTED' || row.outcome === 'MATCHED_EXISTING'
const statementFact = ({ ordinal, date, amount, description }: CheckLine): StatementFact =>
  ({ ordinal, date, amount, description: description.replace(/[\p{Cc}\p{Cf}]/gu, '') })
const ledgerFact = ({ id, date, amount }: LedgerFact): LedgerFact => ({ id, date, amount })

/** Verify the actual rows as well as the immutable batch's count assertions. */
function evidenceLimit(input: CheckInput): string | null {
  const { lines, ledger, counts, inputCount, start, end } = input
  if (!lines.length) return counts.locked ? `No statement rows available: ${counts.locked} locked.` : 'No statement rows were captured.'
  if (!!start !== !!end) return 'The file gives only one period date.'
  if (start && end) {
    if (!validDay(start) || !validDay(end)) return 'The declared dates are invalid.'
    if (end < start) return 'The declared period has its end before start.'
    if (lines.some(l => l.date < start || l.date > end)) return 'Rows fall outside the declared statement period.'
  }
  if (input.basis !== (start ? 'DECLARED_PERIOD' : 'OBSERVED_SPAN')) return 'The statement basis is inconsistent.'
  if (!input.currency.trim() || input.currency.toUpperCase() !== input.accountCurrency.toUpperCase())
    return 'Statement currency does not match the account currency.'
  if (!lines.every(valid) || !ledger.every(valid) ||
      [input.opening, input.closing, input.credits, input.debits].some(v => v !== null && !exact(v)))
    return 'A date or amount is invalid.'

  const tally = { INSERTED: 0, MATCHED_EXISTING: 0, SOURCE_ONLY: 0, EXCLUDED_OWNER: 0, AMBIGUOUS_PENDING: 0 }
  const ordinals = new Set<number>(), identities = new Set<string>(), links = new Set<string>()
  for (const l of lines) {
    if (!Number.isInteger(l.ordinal) || l.ordinal < 0 || l.ordinal >= inputCount || ordinals.has(l.ordinal) ||
        !l.bankHash.trim() || !Number.isInteger(l.occurrence) || l.occurrence < 0 || identities.has(identity(l)) ||
        linked(l) !== !!l.transactionId || (l.transactionId && links.has(l.transactionId)))
      return 'Statement links are missing, duplicated or inconsistent.'
    ordinals.add(l.ordinal)
    identities.add(identity(l))
    if (l.transactionId) links.add(l.transactionId)
    tally[l.outcome]++
  }
  if (new Set(ledger.map(l => l.id)).size !== ledger.length) return 'Ledger entries are duplicated.'
  if (input.completeness === 'UNKNOWN') return 'The full statement could not be read reliably.'
  if (counts.inserted !== tally.INSERTED || counts.matchedExisting !== tally.MATCHED_EXISTING ||
      counts.sourceOnly !== tally.SOURCE_ONLY || counts.excluded !== tally.EXCLUDED_OWNER ||
      counts.ambiguous !== tally.AMBIGUOUS_PENDING ||
      [counts.locked, counts.unreadable, counts.rejected].some(n => n === null || !Number.isInteger(n) || n < 0) ||
      lines.length + (counts.locked ?? 0) + (counts.unreadable ?? 0) + (counts.rejected ?? 0) !== inputCount)
    return 'The statement row counts are missing or inconsistent.'
  return null
}

function internalDifferences(input: CheckInput): StatementCheck['discrepancies'] {
  const discrepancies: StatementCheck['discrepancies'] = []
  const compare = (field: 'closing' | 'credits' | 'debits', declared: string | null, calculated: Money) => {
    if (declared !== null && !calculated.eq(declared))
      discrepancies.push({ field, declared: fmtMoney(declared), calculated: fmtMoney(calculated) })
  }
  const amounts = input.lines.map(l => money(l.amount))
  const credits = sum(amounts.filter(a => a.gt(0))), debits = sum(amounts.filter(a => a.lt(0)))
  if (input.opening !== null) compare('closing', input.closing, money(input.opening).plus(credits).plus(debits))
  compare('credits', input.credits, credits)
  // Banks declare debits either as a positive magnitude or as a signed sum.
  compare('debits', input.debits, input.debits && money(input.debits).gt(0) ? debits.abs() : debits)
  return discrepancies
}

export function evaluateStatement(input: CheckInput): StatementCheck {
  const { batchId, accountId, asOf, currency, currencyBasis, basis, counts, lines, ledger } = input
  const { from, to } = statementScope(input)
  const inScope = (row: LedgerFact) => !!from && !!to && row.date >= from && row.date <= to
  const invalid = evidenceLimit(input)
  const complete = !invalid && input.completeness === 'COMPLETE' &&
    deriveCompleteness({ sourceKind: 'csv', extractionVerified: true, inputCount: input.inputCount, counts }) === 'COMPLETE'
  // Owner exclusions are captured facts; locked/unreadable/rejected rows are not.
  const discrepancies = !invalid && !counts.locked && !counts.unreadable && !counts.rejected
    ? internalDifferences(input) : []
  const missing: StatementCheck['missing'] = [], changed: StatementCheck['changed'] = []
  const groups: StatementCheck['groups'] = [], extra: LedgerFact[] = []
  let matched = 0

  // Reserve explicit IDs first, including changed links outside the period.
  const unused = new Map(ledger.map(row => [row.id, row]))
  const unresolved: CheckLine[] = []
  for (const line of lines) {
    const live = linked(line) && line.transactionId ? unused.get(line.transactionId) : null
    if (!live) { unresolved.push(line); continue }
    unused.delete(live.id)
    if (equal(line, live)) matched++
    else changed.push({ statement: statementFact(line), ledger: ledgerFact(live) })
  }

  // Only later, captured insertions carry original (not allocated) identity.
  // A broken explicit link can be annotated but never transferred.
  const candidates = new Map<string, Set<string>>()
  for (const repair of input.repairs) {
    const ids = candidates.get(identity(repair)) ?? new Set<string>()
    ids.add(repair.transactionId)
    candidates.set(identity(repair), ids)
  }
  const unlinked = new Map<string, CheckLine[]>()
  for (const line of unresolved) {
    if (line.outcome === 'SOURCE_ONLY' || (linked(line) && line.transactionId)) {
      const possible = invalid ? [] : [...(candidates.get(identity(line)) ?? [])].filter(id => {
        const live = unused.get(id)
        return live && inScope(live) && equal(line, live)
      })
      if (possible.length === 1) {
        unused.delete(possible[0])
        if (line.outcome === 'SOURCE_ONLY') matched++
        else missing.push({ ...statementFact(line), possibleRepairId: possible[0] })
      } else missing.push(statementFact(line))
      continue
    }
    const k = key(line)
    const bucket = unlinked.get(k) ?? []
    bucket.push(line)
    unlinked.set(k, bucket)
  }

  // If identity is unknown, only an excess is provable. Never pick an
  // arbitrary memo from a partly covered group or count a named row twice.
  const available = new Map<string, number>()
  for (const live of unused.values()) {
    if (!inScope(live)) continue
    const k = key(live)
    if (unlinked.has(k)) available.set(k, (available.get(k) ?? 0) + 1)
    else if (complete) extra.push(ledgerFact(live))
  }
  for (const [k, rows] of unlinked) {
    const count = available.get(k) ?? 0
    const { date, amount } = rows[0]
    if (!count) {
      for (const row of rows) missing.push(statementFact(row))
    } else if (rows.length > count) groups.push({ date, amount, side: 'statement', count: rows.length - count })
    else if (complete && count > rows.length) groups.push({ date, amount, side: 'ledger', count: count - rows.length })
  }

  const status = discrepancies.length ? 'internal_mismatch'
    : missing.length || changed.length || groups.length ? 'difference'
    : !complete ? 'unavailable' : extra.length ? 'difference' : 'pass'
  const limit = invalid ?? (!complete
    ? `Statement incomplete: ${counts.locked} locked, ${counts.unreadable} unreadable, ${counts.rejected} rejected, ${counts.excluded} excluded, ${counts.ambiguous} unresolved.`
    : basis === 'OBSERVED_SPAN' ? OBSERVED_SCOPE_LIMIT : null)
  const netDifference = complete
    ? fmtMoney(sum(lines.map(l => l.amount)).minus(sum(ledger.filter(inScope).map(l => l.amount)))) : null
  return { status, batchId, accountId, asOf, currency, currencyBasis, basis, from, to, limit,
    matched, netDifference, missing, changed, extra, groups, discrepancies }
}
