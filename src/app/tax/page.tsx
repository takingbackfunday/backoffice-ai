import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { Sidebar } from '@/components/layout/sidebar'
import { Header } from '@/components/layout/header'
import { PeriodLockCard } from '@/components/settings/period-lock-card'
import { TaxProgressSection } from '@/components/tax-hub/tax-progress-section'
import { TaxDocumentsSection } from '@/components/tax-hub/tax-documents-section'
import { VendorTinPanel } from '@/components/tax-hub/vendor-tin-panel'
import { loadTaxHubData } from '@/lib/tax-hub/load'
import { propertyAccountingEnabled } from '@/lib/tax-close/proration-service'

export default async function TaxHubPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string }>
}) {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const params = await searchParams
  const parsedYear = params.year ? Number(params.year) : NaN
  const requestedYear = Number.isInteger(parsedYear) && parsedYear >= 2000 && parsedYear <= 2100 ? parsedYear : null

  const data = await loadTaxHubData(userId, requestedYear)
  const year = data.taxYear

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col">
        <Header title="Tax Hub" />
        <main className="max-w-5xl flex-1 space-y-8 p-6" role="main">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-lg font-semibold">Tax Hub — {year}</h1>
              <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
                Day-to-day tax work is driven via MCP. This page tracks overall progress, documents and
                exports by step, and the app-only actions (sealed vendor TINs and the period lock).
              </p>
            </div>
            <div className="flex items-center gap-2 text-sm">
              {year - 1 >= 2000 ? (
                <Link href={`/tax?year=${year - 1}`} className="rounded border border-black/15 px-2 py-1 text-xs hover:bg-muted/40">
                  ← {year - 1}
                </Link>
              ) : (
                <span className="rounded border border-black/15 px-2 py-1 text-xs text-muted-foreground/50" aria-disabled="true">← {year - 1}</span>
              )}
              <span className="text-xs text-muted-foreground">{year}</span>
              {year + 1 <= 2100 ? (
                <Link href={`/tax?year=${year + 1}`} className="rounded border border-black/15 px-2 py-1 text-xs hover:bg-muted/40">
                  {year + 1} →
                </Link>
              ) : (
                <span className="rounded border border-black/15 px-2 py-1 text-xs text-muted-foreground/50" aria-disabled="true">{year + 1} →</span>
              )}
            </div>
          </div>

          <TaxProgressSection data={data} />
          <TaxDocumentsSection data={data} />
          <VendorTinPanel vendors={data.vendors} />

          {propertyAccountingEnabled() && (
            <section id="property-accounting" className="rounded-lg border p-4 text-sm">
              <h2 className="font-semibold">Property accounting</h2>
              <p className="mt-1 text-muted-foreground">
                Fixed-asset register with MACRS schedules (feeds Schedule E Line 18) and the mileage log
                (feeds Schedule E Line 6). Posting, promotion and disposals are app-only.
              </p>
              <div className="mt-2 flex gap-3">
                <Link href="/fixed-assets" className="underline">Fixed assets</Link>
                <Link href="/mileage" className="underline">Mileage log</Link>
              </div>
            </section>
          )}

          {data.isPeriodLocksEnabled ? (
            <PeriodLockCard />
          ) : (
            <section id="period-lock" className="rounded-lg border p-4 text-sm">
              <h2 className="font-semibold">Bookkeeping period lock</h2>
              <p className="mt-1 text-muted-foreground">The period lock feature is off.</p>
            </section>
          )}
        </main>
      </div>
    </div>
  )
}
