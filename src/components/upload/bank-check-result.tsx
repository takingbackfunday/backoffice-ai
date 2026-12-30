'use client'

import { useState, type ReactNode } from 'react'
import type { FileCheck, StatementCheck, UploadChecks } from '@/lib/source-statements/check'
import { OBSERVED_SCOPE_LIMIT } from '@/lib/source-statements/check'
import type { UncapturedCheckDetail } from './import-outcome'

const PAGE_SIZE = 20

const STATUS_ORDER: Record<FileCheck['status'], number> = {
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

/** Plain display text only: control and format/bidi characters become spaces, markup stays escaped by React. */
function sanitizeDescription(description: string): string {
  return description.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim()
}

function statusHeading(status: StatementCheck['status']): string {
  switch (status) {
    case 'pass':
      return 'Bank check passed'
    case 'internal_mismatch':
      return 'Bank check found differences'
    case 'difference':
      return 'Bank check found differences'
    case 'unavailable':
      return 'Bank check unavailable'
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

function OpenDayButton({
  accountId,
  date,
  onOpenDay,
}: {
  accountId: string
  date: string
  onOpenDay: (accountId: string, date: string) => void
}) {
  return (
    <button
      type="button"
      onClick={() => onOpenDay(accountId, date)}
      className="shrink-0 rounded border border-current px-1.5 py-0.5 text-xs font-medium"
    >
      Open day {date}
    </button>
  )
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

function CheckSection({
  result,
  fileLabel,
  onOpenDay,
}: {
  result: StatementCheck
  fileLabel?: string
  onOpenDay: (accountId: string, date: string) => void
}) {
  const { currency, accountId } = result
  const sectionClass =
    result.status === 'pass'
      ? 'border-green-200 bg-green-50 text-green-950'
      : result.status === 'unavailable'
        ? 'border-muted bg-muted/40'
        : 'border-amber-200 bg-amber-50 text-amber-950'

  return (
    <section className={`space-y-1 break-words rounded-md border px-3 py-2 ${sectionClass}`}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        {fileLabel && <span className="font-medium">{fileLabel}</span>}
        <strong>{statusHeading(result.status)}</strong>
        {result.status !== 'unavailable' && (
          <span className="text-muted-foreground">Matched {result.matched}</span>
        )}
        <time dateTime={result.asOf}>As of {result.asOf.slice(0, 16).replace('T', ' ')} UTC</time>
      </div>

      <p>{basisText(result)}</p>
      {result.basis !== 'OBSERVED_SPAN' && result.limit && <p>{result.limit}</p>}
      <p>{currencyText(result)}</p>

      {result.discrepancies.length > 0 && (
        <div className="space-y-1">
          <p>The statement totals don’t match its rows. Check the file or column mapping.</p>
          <LimitedList
            heading="Internal discrepancy"
            items={result.discrepancies}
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
        items={result.missing}
        renderItem={(item, index) => {
          const description = sanitizeDescription(item.description)
          return (
            <li key={`${item.ordinal}-${index}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span>
                {item.date} · {item.amount} {currency}
                {description ? ` · ${description}` : ''}
              </span>
              {item.possibleRepairId && (
                <span>Possible repair: entry {item.possibleRepairId} is in the ledger.</span>
              )}
              <OpenDayButton accountId={accountId} date={item.date} onOpenDay={onOpenDay} />
            </li>
          )
        }}
      />

      <LimitedList
        heading="Changed entries"
        items={result.changed}
        renderItem={(item, index) => {
          const description = sanitizeDescription(item.statement.description)
          return (
            <li key={`${item.statement.ordinal}-${index}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span>
                Statement {item.statement.date} · {item.statement.amount} {currency}
                {description ? ` · ${description}` : ''}
              </span>
              <span>
                Entry {item.ledger.date} · {item.ledger.amount} {currency}
              </span>
              <OpenDayButton accountId={accountId} date={item.statement.date} onOpenDay={onOpenDay} />
              {item.ledger.date !== item.statement.date && (
                <OpenDayButton accountId={accountId} date={item.ledger.date} onOpenDay={onOpenDay} />
              )}
            </li>
          )
        }}
      />

      <LimitedList
        heading="In entries but not in statement (ledger-only)"
        items={result.extra}
        renderItem={(item, index) => (
          <li key={`${item.id}-${index}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span>
              {item.date} · {item.amount} {currency} · entry {item.id}
            </span>
            <OpenDayButton accountId={accountId} date={item.date} onOpenDay={onOpenDay} />
          </li>
        )}
      />

      <LimitedList
        heading="Counts by date and amount"
        items={result.groups}
        renderItem={(item, index) => (
          <li key={`${item.side}-${item.date}-${item.amount}-${index}`} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <span>
              {item.side === 'statement' ? 'In statement only' : 'In entries only'}: {item.count} excess{' '}
              {item.count === 1 ? 'row' : 'rows'} on {item.date} for {item.amount} {currency}
            </span>
            <OpenDayButton accountId={accountId} date={item.date} onOpenDay={onOpenDay} />
          </li>
        )}
      />

      {result.status !== 'pass' && result.netDifference !== null && (
        <p>
          <span className="font-medium">Net difference:</span> {result.netDifference} {currency} —
          explanatory only; it does not decide the result.
        </p>
      )}
    </section>
  )
}

export function BankCheckResult({
  checks,
  onOpenDay,
  unavailableDetail,
  onOpenTransactions,
}: {
  checks: UploadChecks
  onOpenDay: (accountId: string, date: string) => void
  unavailableDetail?: UncapturedCheckDetail
  onOpenTransactions?: () => void
}) {
  if (checks.kind !== 'checked') {
    const failed = checks.kind === 'failed'
    return (
      <div
        role={failed ? 'alert' : 'status'}
        className={`space-y-1 rounded-md border px-3 py-2 text-xs ${
          failed ? 'border-red-200 bg-red-50 text-red-950' : 'border-muted bg-muted/40'
        }`}
      >
        <p>
          <strong>{failed ? 'Bank check failed' : 'Bank check unavailable'}</strong>{' '}
          <time dateTime={checks.asOf}>As of {checks.asOf.slice(0, 16).replace('T', ' ')} UTC</time>
        </p>
        <p>
          {failed
            ? 'Your import is complete. The check could not finish.'
            : unavailableDetail?.importStatus ?? 'This upload has no saved CSV statement to compare.'}
        </p>
        {!failed && unavailableDetail && (
          <>
            <p>{unavailableDetail.reason}</p>
            <p>{unavailableDetail.recovery}</p>
          </>
        )}
        {onOpenTransactions && (
          <button
            type="button"
            onClick={onOpenTransactions}
            className="rounded border border-current px-2 py-0.5 text-xs font-medium"
          >
            Open Transactions
          </button>
        )}
      </div>
    )
  }

  if (checks.results.length === 0) {
    return (
      <div role="status" className="space-y-1 rounded-md border border-muted bg-muted/40 px-3 py-2 text-xs">
        <p>
          <strong>Bank check unavailable</strong>
        </p>
        <p>No statement check result is available.</p>
      </div>
    )
  }

  const ordered = checks.results
    .map((result, index) => ({ result, index }))
    .sort((a, b) => STATUS_ORDER[a.result.status] - STATUS_ORDER[b.result.status] || a.index - b.index)

  const multi = checks.results.length > 1
  const passed = checks.results.filter((result) => result.status === 'pass').length
  const withDifferences = checks.results.filter(
    (result) => result.status === 'difference' || result.status === 'internal_mismatch',
  ).length
  const unavailable = checks.results.filter((result) => result.status === 'unavailable').length
  const failed = checks.results.filter(result => result.status === 'failed').length
  const summaryParts = [
    passed > 0 ? `${passed} passed` : null,
    withDifferences > 0 ? `${withDifferences} with differences` : null,
    unavailable > 0 ? `${unavailable} unavailable` : null,
    failed > 0 ? `${failed} failed` : null,
  ].filter((part): part is string => part !== null)

  return (
    <div className="space-y-2 text-xs">
      {multi && (
        <p className="text-muted-foreground">
          {checks.results.length} files · {summaryParts.join(' · ')}
        </p>
      )}
      {ordered.map(({ result, index }) => result.status === 'failed' ? (
        <p key={result.batchId} role="alert">File {index + 1} · Bank check failed. Your import is complete.{' '}
          <time dateTime={result.asOf}>As of {result.asOf.slice(0, 16).replace('T', ' ')} UTC</time>
        </p>
      ) : (
        <CheckSection
          key={`${result.batchId}-${index}`}
          result={result}
          fileLabel={multi ? `File ${index + 1}` : undefined}
          onOpenDay={onOpenDay}
        />
      ))}
    </div>
  )
}
