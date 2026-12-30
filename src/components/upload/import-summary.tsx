import Link from 'next/link'
import type { UploadState } from '@/types'
import type { UploadChecks } from '@/lib/source-statements/check'
import { BankCheckResult } from './bank-check-result'
import { classifyImportEvidence, committedOutcomeMessage, importOutcomeMessage, uncapturedCheckDetail, type ImportInputKind } from './import-outcome'
import { ReconciliationNotices } from './reconciliation-notices'

export function ImportSummary({ receipt, checks, navigate, inputKinds }: {
  receipt: NonNullable<UploadState['lastImport']>
  checks?: UploadChecks
  navigate: (href: string) => void
  inputKinds?: readonly ImportInputKind[]
}) {
  const { imported, duplicates, reconciliations, fileCount, perFile, lockedRows } = receipt
  const evidence = classifyImportEvidence(reconciliations, fileCount ?? perFile?.length)
  const mismatch = evidence.kind === 'statement_totals_mismatch'
  const captured = perFile?.some(f => f.sourceBatchId)
  const openDay = (accountId: string, date: string) =>
    navigate(`/transactions?${new URLSearchParams({ accountId, dateFrom: date, dateTo: date })}`)
  const openTransactions = () => navigate('/transactions')
  return <>
    {perFile?.map((f, i) => <p key={i} className="break-all text-sm">
      {i + 1}. {f.filename}: {f.imported} imported · {f.duplicates} duplicates · {f.excluded} excluded · {f.locked} locked · {f.unreadable} unreadable
    </p>)}
    {checks && <BankCheckResult
      checks={checks}
      onOpenDay={openDay}
      unavailableDetail={!captured && checks.kind === 'unavailable'
        ? uncapturedCheckDetail({ imported, duplicates, inputKinds })
        : undefined}
      onOpenTransactions={imported > 0 && (checks.kind === 'failed' || (!captured && checks.kind === 'unavailable')) ? openTransactions : undefined}
    />}
    {!captured && (!checks || evidence.kind !== 'no_bank_comparison') && (
      <div className="space-y-2">
        <p className={mismatch && imported > 0 ? 'text-sm text-amber-800' : 'text-sm text-muted-foreground'} role="status">
          {committedOutcomeMessage({ imported, duplicates, evidence })}
        </p>
        {mismatch && imported <= 0 && <p className="text-sm text-amber-800" role="status">{importOutcomeMessage(evidence)}</p>}
        {mismatch && <ReconciliationNotices items={evidence.mismatched} variant="banner" />}
      </div>
    )}
    {lockedRows?.count ? <p className="rounded border border-amber-500 p-2 text-sm" role="status">
      {lockedRows.count} row(s) from {lockedRows.firstDate} to {lockedRows.lastDate} were not imported because the period is locked.
      These rows may be missing from the closed books. <Link className="underline" href="/tax#period-lock">Review the period lock</Link>.
    </p> : null}
  </>
}
