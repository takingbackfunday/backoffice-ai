import Link from 'next/link'
import type { loadScopedTaxWarnings } from '@/lib/tax-warnings/service'

export function ScopedTaxWarnings({ result }: { result: Awaited<ReturnType<typeof loadScopedTaxWarnings>> }) {
  if (result.unavailable) return <p role="status" className="text-xs text-muted-foreground">Tax guardrails unavailable: {result.unavailable}</p>
  return <details className="space-y-2 text-xs">
    <summary className="cursor-pointer font-medium">Tax guardrails ({result.warningCount})</summary>
    <p className="text-muted-foreground">These are review clues. They do not block approval or change classifications.</p>
    {result.warnings.length ? <ul className="space-y-2">{result.warnings.map(warning => <li key={`${warning.code}:${warning.transactionIds.join()}`} className="break-words">
      <span className="font-medium">{warning.code.replaceAll('_', ' ').toLowerCase()}</span> · {warning.currency} {(warning.totalCents / 100).toFixed(2)} · {warning.transactionCount} {warning.transactionCount === 1 ? 'row' : 'rows'}
      <p>{warning.message} <Link className="underline" href={warning.deepLink}>Review ledger</Link></p>
      <p className="text-muted-foreground">IDs: {warning.transactionIds.join(', ')}{warning.transactionCount > warning.transactionIds.length && ' …'}</p>
    </li>)}</ul> : <p>No additional findings.</p>}
    {result.warningCount > result.warnings.length && <p className="text-muted-foreground">Showing the first {result.warnings.length} findings.</p>}
  </details>
}
