import { auth } from '@clerk/nextjs/server'
import { redirect, notFound } from 'next/navigation'
import Link from 'next/link'
import { PageShell } from '@/components/layout/page-shell'
import { tax1099Enabled } from '@/lib/tax-1099/config'
import { loadTax1099Report } from '@/lib/tax-1099/service'
import { Tax1099Error } from '@/lib/tax-1099/thresholds'
import { centsToString, type Cents } from '@/lib/tax-close/types'
import type { Tax1099Status } from '@/lib/tax-1099/compute'

interface PageProps {
  searchParams: Promise<{ year?: string }>
}

const STATUS_STYLES: Record<Tax1099Status, string> = {
  READY: 'bg-green-100 text-green-800',
  MISSING_W9: 'bg-amber-100 text-amber-800',
  MISSING_TIN: 'bg-amber-100 text-amber-800',
  MISSING_ADDRESS: 'bg-amber-100 text-amber-800',
  UNKNOWN_CLASSIFICATION: 'bg-amber-100 text-amber-800',
  UNLINKED_PAYEE_REVIEW: 'bg-red-100 text-red-800',
  BELOW_THRESHOLD: 'bg-stone-100 text-stone-600',
  EXEMPT: 'bg-stone-100 text-stone-600',
}

const money = (cents: Cents) => `$${centsToString(cents)}`

export default async function Tax1099Page({ searchParams }: PageProps) {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')
  if (!tax1099Enabled()) notFound()

  const params = await searchParams
  const taxYear = params.year ? Number(params.year) : new Date().getUTCFullYear()
  if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > 2100) notFound()

  let result: Awaited<ReturnType<typeof loadTax1099Report>>
  try {
    result = await loadTax1099Report(userId, taxYear)
  } catch (err) {
    if (err instanceof Tax1099Error) {
      return (
        <PageShell breadcrumb={[{ label: 'Tax 1099' }]}>
          <div className="max-w-3xl space-y-4">
            <h1 className="text-lg font-semibold">1099 readiness — {taxYear}</h1>
            <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800">{err.message}</p>
          </div>
        </PageShell>
      )
    }
    throw err
  }
  const { report, scopeSource } = result

  return (
    <PageShell breadcrumb={[{ label: 'Tax 1099' }]}>
      <div className="space-y-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold">1099 readiness — {taxYear}</h1>
            <p className="text-sm text-muted-foreground">
              Threshold {money(report.thresholdCents)} · scope {scopeSource === 'TAX_CLOSE' ? 'tax-close accounts' : 'all accounts'} · network patterns {report.networkPatternVersion}
            </p>
          </div>
          <div className="flex items-center gap-2 text-sm">
            <Link href={`/tax-1099?year=${taxYear - 1}`} className="rounded border border-black/15 px-2 py-1 text-xs hover:bg-muted/40">← {taxYear - 1}</Link>
            <Link href={`/tax-1099?year=${taxYear + 1}`} className="rounded border border-black/15 px-2 py-1 text-xs hover:bg-muted/40">{taxYear + 1} →</Link>
            <a href={`/api/finance/tax-1099/export?year=${taxYear}`} className="rounded bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-700">
              Download CSV
            </a>
          </div>
        </div>

        <p className="rounded-md border border-black/10 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">{report.disclaimer}</p>

        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {[
            { label: 'Candidate total', value: money(report.totals.candidateCents) },
            { label: 'At/above threshold', value: money(report.totals.atOrAboveThresholdCents) },
            { label: 'Ready', value: money(report.totals.readyCents) },
            { label: 'Excluded network', value: money(report.totals.excludedNetworkCents) },
          ].map((stat) => (
            <div key={stat.label} className="rounded-lg border bg-card p-3">
              <p className="text-xs text-muted-foreground">{stat.label}</p>
              <p className="text-sm font-semibold">{stat.value}</p>
            </div>
          ))}
        </div>

        {report.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No 1099 candidates found for {taxYear}. Service payments to vendors appear here once the year&apos;s ledger is imported.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/30 text-left text-xs text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Vendor / Payee</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 text-right font-medium">Total</th>
                  <th className="px-3 py-2 text-right font-medium">Excluded network</th>
                  <th className="px-3 py-2 font-medium">TIN</th>
                  <th className="px-3 py-2 text-right font-medium">Lines</th>
                </tr>
              </thead>
              <tbody>
                {report.rows.map((row) => (
                  <tr key={row.key} className="border-b last:border-0">
                    <td className="px-3 py-2">
                      {row.vendorId ? (
                        <Link href={`/vendors/${row.vendorId}`} className="font-medium hover:underline">{row.label ?? row.vendorId}</Link>
                      ) : (
                        <span className="font-medium">{row.label ?? 'Unlinked payee'}</span>
                      )}
                      {row.vendorId && row.payeeId && <span className="block text-xs text-muted-foreground">via payee</span>}
                    </td>
                    <td className="px-3 py-2">
                      <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLES[row.status]}`}>{row.status}</span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono">{money(row.totalCents)}</td>
                    <td className="px-3 py-2 text-right font-mono text-muted-foreground">{row.excludedNetworkCents > 0 ? money(row.excludedNetworkCents) : '—'}</td>
                    <td className="px-3 py-2 text-xs">{row.tinStatus ?? '—'}</td>
                    <td className="px-3 py-2 text-right text-muted-foreground">{row.candidateLineCount}{row.excludedNetworkLineCount > 0 ? ` (+${row.excludedNetworkLineCount} excl.)` : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </PageShell>
  )
}
