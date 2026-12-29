'use client'

import { useState, type ReactNode } from 'react'
import type { ScopedCheck, ScopedStatementChecks, StatementCheck } from '@/lib/source-statements/check'
import { OBSERVED_SCOPE_LIMIT, SCOPE_LIMIT_BATCH_ID, SCOPE_LIMIT_MESSAGE } from '@/lib/source-statements/check'

const PAGE_SIZE = 20

const STATUS_ORDER: Record<ScopedCheck['status'], number> = {
  internal_mismatch: 0,
  difference: 1,
  unavailable: 2,
  failed: 2,
  pass: 3,
}

const FIELD_LABELS: Record<StatementCheck['discrepancies'][number]['field'], string> = {
  closing: 'Closing balance',
  credits: 'Credits',
  debits: 'Debits',
}

export interface SourceCheckSummaryProps {
  enabled: boolean
  accountId?: string | null
  dateFrom?: string
  dateTo?: string
  checks: ScopedStatementChecks | null
  loading: boolean
  error: string | null
  /** Widens the transaction filters to a check's full statement period; falls back to a plain link when absent. */
  onOpenFullPeriod?: (accountId: string, dateFrom: string, dateTo: string) => void
}

/** Plain display text only: control and format/bidi characters become spaces, markup stays escaped by React. */
function sanitizeDescription(description: string): string {
  return description.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()
}

function statusHeading(status: ScopedCheck['status']): string {
  switch (status) {
    case 'pass':
      return 'Bank check passed'
    case 'internal_mismatch':
      return 'Bank check found differences'
    case 'difference':
      return 'Bank check found differences'
    case 'unavailable':
      return 'Bank check unavailable'
    case 'failed':
      return 'Bank check failed'
  }
}

function basisText(result: StatementCheck): string {
  switch (result.basis) {
    case 'DECLARED_PERIOD':
      return result.from && result.to
        ? `Declared statement period: ${result.from} to ${result.to}.`
        : 'Declared statement period.'
    case 'OBSERVED_SPAN':
      return `${result.limit || OBSERVED_SCOPE_LIMIT}${result.from && result.to ? ` Observed rows: ${result.from} to ${result.to}.` : ''}`
    case 'UNKNOWN':
      return 'Basis unavailable: no usable statement period is available for this check.'
  }
}

function currencyText(result: StatementCheck): string {
  return result.currencyBasis === 'ACCOUNT'
    ? `Currency assumed from the account: ${result.currency} (not declared in the file).`
    : `Currency declared in the file: ${result.currency}.`
}

/** A narrow date filter must never reveal rows outside it before the owner opens the full statement period. */
function extendsBeyondFilter(check: StatementCheck, dateFrom?: string, dateTo?: string): boolean {
  return Boolean(
    (dateFrom && check.from && check.from < dateFrom) ||
    (dateTo && check.to && check.to > dateTo),
  )
}

function asOfLabel(asOf: string): string {
  return `As of ${asOf.slice(0, 16).replace('T', ' ')} UTC`
}

/** Renders one page of rows at a time, so a very large difference set never mounts all at once. */
function LimitedList<T>({
  heading,
  items,
  renderItem,
}: {
  heading: string
  items: readonly T[]
  renderItem: (item: T, index: number) => ReactNode
}) {
  const [visible, setVisible] = useState(PAGE_SIZE)
  if (items.length === 0) return null
  const shown = items.slice(0, visible)
  return (
    <div className="space-y-1">
      <p className="font-medium">
        {heading} ({items.length})
      </p>
      <ul className="space-y-1">
        {shown.map((item, index) => renderItem(item, index))}
      </ul>
      {items.length > shown.length && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">
            Showing {shown.length} of {items.length}
          </span>
          <button
            type="button"
            onClick={() => setVisible((count) => count + PAGE_SIZE)}
            className="rounded border border-current px-1.5 py-0.5 text-xs font-medium"
          >
            Show more
          </button>
        </div>
      )}
    </div>
  )
}

function OpenFullPeriodLink({
  accountId,
  from,
  to,
  onOpenFullPeriod,
}: {
  accountId: string
  from: string
  to: string
  onOpenFullPeriod?: SourceCheckSummaryProps['onOpenFullPeriod']
}) {
  const label = `Open full statement period (${from} to ${to})`
  const className = 'rounded border border-current px-1.5 py-0.5 text-xs font-medium'
  if (onOpenFullPeriod) {
    return (
      <button type="button" onClick={() => onOpenFullPeriod(accountId, from, to)} className={className}>
        {label}
      </button>
    )
  }
  const href = `/transactions?accountId=${encodeURIComponent(accountId)}&dateFrom=${encodeURIComponent(from)}&dateTo=${encodeURIComponent(to)}`
  return (
    <a href={href} className={className}>
      {label}
    </a>
  )
}

function CheckSection({
  check,
  dateFrom,
  dateTo,
  onOpenFullPeriod,
}: {
  check: ScopedCheck
  dateFrom?: string
  dateTo?: string
  onOpenFullPeriod?: SourceCheckSummaryProps['onOpenFullPeriod']
}) {
  if (check.status === 'failed') {
    return (
      <section
        role="alert"
        className="space-y-1 break-words rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-950"
      >
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <strong>Bank check failed</strong>
          <time dateTime={check.asOf}>{asOfLabel(check.asOf)}</time>
        </div>
        <p>{check.batchId === SCOPE_LIMIT_BATCH_ID ? SCOPE_LIMIT_MESSAGE : 'This delivery\u2019s check could not finish.'}</p>
      </section>
    )
  }

  const { currency } = check
  const sectionClass =
    check.status === 'pass'
      ? 'border-green-200 bg-green-50 text-green-950'
      : check.status === 'unavailable'
        ? 'border-muted bg-muted/40'
        : 'border-amber-200 bg-amber-50 text-amber-950'
  const narrow = extendsBeyondFilter(check, dateFrom, dateTo)

  return (
    <section className={`space-y-1 break-words rounded-md border px-3 py-2 ${sectionClass}`}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <strong>{statusHeading(check.status)}</strong>
        {check.deliveryCount > 1 && (
          <span className="rounded border border-current px-1.5 py-0.5 text-xs font-medium">
            ×{check.deliveryCount} deliveries
          </span>
        )}
        {check.status !== 'unavailable' && (
          <span className="text-muted-foreground">Matched {check.matched}</span>
        )}
        <time dateTime={check.asOf}>{asOfLabel(check.asOf)}</time>
      </div>

      <p>{basisText(check)}</p>
      {check.basis !== 'OBSERVED_SPAN' && check.limit && <p>{check.limit}</p>}
      <p>{currencyText(check)}</p>

      {narrow ? (
        <div className="space-y-1">
          <p>
            Matched {check.matched} · Missing {check.missing.length} · Changed {check.changed.length} ·
            In entries but not in statement {check.extra.length} · Count groups {check.groups.length} ·
            Internal discrepancies {check.discrepancies.length}
          </p>
          {check.from && check.to && (
            <OpenFullPeriodLink
              accountId={check.accountId}
              from={check.from}
              to={check.to}
              onOpenFullPeriod={onOpenFullPeriod}
            />
          )}
        </div>
      ) : (
        <>
          {check.discrepancies.length > 0 && (
            <div className="space-y-1">
              <p>The statement totals don’t match its rows. Check the file or column mapping.</p>
              <LimitedList
                heading="Internal discrepancy"
                items={check.discrepancies}
                renderItem={(item, index) => (
                  <li key={`${item.field}-${index}`}>
                    {FIELD_LABELS[item.field]}: declared {item.declared} {currency}, calculated{' '}
                    {item.calculated} {currency}
                  </li>
                )}
              />
            </div>
          )}

          <LimitedList
            heading="Missing from entries (statement-only)"
            items={check.missing}
            renderItem={(item, index) => {
              const description = sanitizeDescription(item.description)
              return (
                <li key={`${item.ordinal}-${index}`}>
                  {item.date} · {item.amount} {currency}
                  {description ? ` · ${description}` : ''}
                  {item.possibleRepairId && (
                    <span> Possible repair: entry {item.possibleRepairId} is in the ledger.</span>
                  )}
                </li>
              )
            }}
          />

          <LimitedList
            heading="Changed entries"
            items={check.changed}
            renderItem={(item, index) => {
              const description = sanitizeDescription(item.statement.description)
              return (
                <li key={`${item.statement.ordinal}-${index}`}>
                  <span>
                    Statement {item.statement.date} · {item.statement.amount} {currency}
                    {description ? ` · ${description}` : ''}
                  </span>{' '}
                  <span>
                    Entry {item.ledger.date} · {item.ledger.amount} {currency}
                  </span>
                </li>
              )
            }}
          />

          <LimitedList
            heading="In entries but not in statement (ledger-only)"
            items={check.extra}
            renderItem={(item, index) => (
              <li key={`${item.id}-${index}`}>
                {item.date} · {item.amount} {currency} · entry {item.id}
              </li>
            )}
          />

          <LimitedList
            heading="Counts by date and amount"
            items={check.groups}
            renderItem={(item, index) => (
              <li key={`${item.side}-${item.date}-${item.amount}-${index}`}>
                {item.side === 'statement' ? 'In statement only' : 'In entries only'}: {item.count} excess{' '}
                {item.count === 1 ? 'row' : 'rows'} on {item.date} for {item.amount} {currency}
              </li>
            )}
          />

          {check.status !== 'pass' && check.netDifference !== null && (
            <p>
              <span className="font-medium">Net difference:</span> {check.netDifference} {currency} —
              explanatory only; it does not decide the result.
            </p>
          )}
        </>
      )}
    </section>
  )
}

/**
 * Read-only bank-check return visit for the selected account. Silent with no
 * intersecting deliveries, never a stale result while loading or after an
 * error, and readable for archived accounts with no upload affordance.
 */
export function SourceCheckSummary({
  enabled,
  accountId,
  dateFrom,
  dateTo,
  checks,
  loading,
  error,
  onOpenFullPeriod,
}: SourceCheckSummaryProps) {
  if (!enabled || !accountId) return null
  if (loading) return null
  if (error) {
    return (
      <div
        role="alert"
        data-testid="source-check-summary"
        className="space-y-1 break-words rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-950"
      >
        <p>
          <strong>Bank check failed</strong>
        </p>
        <p>The bank check could not be loaded. Your transactions are unaffected.</p>
      </div>
    )
  }
  if (!checks || checks.checks.length === 0) return null

  const ordered = checks.checks
    .map((check, index) => ({ check, index }))
    .sort((a, b) => STATUS_ORDER[a.check.status] - STATUS_ORDER[b.check.status] || a.index - b.index)

  return (
    <div data-testid="source-check-summary" className="space-y-2 text-xs">
      {ordered.map(({ check, index }) => (
        <CheckSection
          key={`${check.batchId}-${index}`}
          check={check}
          dateFrom={dateFrom}
          dateTo={dateTo}
          onOpenFullPeriod={onOpenFullPeriod}
        />
      ))}
    </div>
  )
}
