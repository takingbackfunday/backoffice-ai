'use client'

import Link from 'next/link'
import { useState, type FormEvent } from 'react'
import { Button } from '@/components/ui/button'
import type { listTaxWarnings } from '@/lib/tax-warnings/service'

const LIMIT = 30

export function TaxWarningsPanel() {
  const [year, setYear] = useState(String(new Date().getUTCFullYear() - 1))
  const [result, setResult] = useState<Awaited<ReturnType<typeof listTaxWarnings>> | null>(null)
  const [offset, setOffset] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function load(checkedYear: string, nextOffset: number) {
    setLoading(true)
    setError(null)
    setResult(null)
    try {
      const query = new URLSearchParams({ year: checkedYear, offset: String(nextOffset), limit: String(LIMIT) })
      const response = await fetch(`/api/finance/tax-warnings?${query}`)
      const body = await response.json()
      if (!response.ok || !body.data) throw new Error(body.error ?? 'Could not check for tax warnings.')
      setResult(body.data)
      setOffset(nextOffset)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not check for tax warnings.')
    } finally { setLoading(false) }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void load(year, 0)
  }

  return <details className="mb-4 space-y-3 rounded-lg border p-4">
    <summary className="cursor-pointer text-sm font-semibold">Check for tax warnings</summary>
    <p className="text-sm text-muted-foreground">These are clues to review, not filing determinations. Checking does not change transactions.</p>
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <label htmlFor="warning-year" className="text-sm">Calendar year</label>
      <input id="warning-year" type="number" min={2000} max={2100} required value={year} disabled={loading}
        onChange={event => setYear(event.target.value)} className="w-24 rounded-md border bg-background px-2 py-1 text-sm" />
      <Button type="submit" size="sm" disabled={loading}>{loading ? 'Checking…' : 'Check ledger'}</Button>
    </form>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {result && <div className="space-y-2 text-sm">
      <p role="status">{result.year}: {result.warningCount ? `${result.warningCount} findings` : 'No findings from the available ledger data'}.</p>
      <ul className="space-y-2">{result.warnings.map(warning => <li key={`${warning.code}:${warning.transactionIds.join()}`} className="rounded-md border p-2">
        <p className="font-medium">{warning.severity === 'info' ? 'Note' : 'Review'} · {warning.currency} {(warning.totalCents / 100).toFixed(2)} · {warning.transactionCount} {warning.transactionCount === 1 ? 'transaction' : 'transactions'}</p>
        <p>{warning.message}</p>
        <Link className="underline" href={warning.deepLink}>Open transaction date</Link>
        <details className="break-all text-muted-foreground"><summary>Transaction IDs{warning.transactionCount > warning.transactionIds.length ? ' (first 100)' : ''}</summary>
          {warning.transactionIds.join(', ')}
        </details>
      </li>)}</ul>
      <div className="flex gap-2">
        {offset > 0 && <Button type="button" size="sm" variant="outline" onClick={() => void load(String(result.year), offset - LIMIT)}>Previous</Button>}
        {result.nextOffset !== null && <Button type="button" size="sm" variant="outline" onClick={() => void load(String(result.year), result.nextOffset!)}>Next</Button>}
      </div>
    </div>}
  </details>
}
