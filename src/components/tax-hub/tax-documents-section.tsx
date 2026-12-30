import Link from 'next/link'
import type { TaxHubData } from '@/lib/tax-hub/load'
import { SavedAccountantHandoffsSection } from './saved-accountant-handoffs-section'

function StepTitle({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-2 text-sm font-semibold">{children}</h3>
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-sm text-muted-foreground">{children}</p>
}

function fmtMoneyAmount(amount: number) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount)
}

function expiryBadge(expiresAt: string | null) {
  if (!expiresAt) return null
  const day = expiresAt.slice(0, 10)
  const expired = expiresAt.slice(0, 10) < new Date().toISOString().slice(0, 10)
  return (
    <span className={`ml-1 inline-block rounded-full px-2 py-0.5 text-[11px] font-medium ${expired ? 'bg-red-100 text-red-800' : 'bg-stone-100 text-stone-700'}`}>
      {expired ? `Expired ${day}` : `Expires ${day}`}
    </span>
  )
}

export function TaxDocumentsSection({ data }: { data: TaxHubData }) {
  const { taxYear, closes, accountsById, importBatches, bills, receipts, receiptCount, vendors, financialSets, isTax1099Enabled, report1099 } = data
  const recordedPeriods = closes.flatMap((close) =>
    close.periods
      .filter((period) => period.sourceEvidence && period.sourceEvidence.trim().length > 0)
      .map((period) => ({ close, period })),
  )

  return (
    <section id="tax-documents" aria-label="Documents and exports" className="space-y-3">
      <h2 className="text-base font-semibold">Documents &amp; exports</h2>

      <div className="rounded-lg border bg-card p-4">
        <StepTitle>Steps 1–2 · Bank statements &amp; imports</StepTitle>
        {recordedPeriods.length === 0 && importBatches.length === 0 ? (
          <Empty>No recorded statement periods or recent imports yet.</Empty>
        ) : (
          <div className="space-y-3 text-sm">
            {recordedPeriods.length > 0 && (
              <ul className="space-y-1">
                {recordedPeriods.map(({ close, period }) => (
                  <li key={period.id} className="flex flex-wrap items-center gap-2">
                    <Link className="font-medium underline" href={`/tax-close/${close.id}`}>
                      {accountsById[period.accountId] ?? period.accountId} · {period.period}
                    </Link>
                    <span className="text-muted-foreground">{period.status}</span>
                    <span className="text-xs text-muted-foreground">{period.sourceEvidence}</span>
                  </li>
                ))}
              </ul>
            )}
            {importBatches.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Recent imports</p>
                <ul className="space-y-1">
                  {importBatches.slice(0, 10).map((batch) => (
                    <li key={batch.id} className="flex flex-wrap gap-x-3 gap-y-0.5">
                      <span className="font-medium">{batch.filename}</span>
                      <span className="text-muted-foreground">{batch.account.name}</span>
                      <span className="text-muted-foreground">{batch.rowCount} rows</span>
                      <span className="text-muted-foreground">{batch.createdAt.slice(0, 10)}</span>
                    </li>
                  ))}
                </ul>
                <Link className="mt-1 inline-block underline" href="/upload">Import more statements</Link>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="rounded-lg border bg-card p-4">
        <StepTitle>Step 3 · Supporting expense docs (bills &amp; receipts)</StepTitle>
        <div className="space-y-3 text-sm">
          {bills.length === 0 ? (
            <Empty>No bills with PDFs for {taxYear}.</Empty>
          ) : (
            <ul className="space-y-1">
              {bills.map((bill) => (
                <li key={bill.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                  <span className="font-medium">{bill.billNumber ?? 'Bill'}</span>
                  <span>{bill.vendor?.name ?? 'Unknown vendor'}</span>
                  <span className="text-muted-foreground">{bill.issueDate.slice(0, 10)}</span>
                  <span>{fmtMoneyAmount(bill.amount)}</span>
                  {bill.fileUrl && (
                    <a className="underline" href={bill.fileUrl} target="_blank" rel="noreferrer">Open PDF</a>
                  )}
                </li>
              ))}
            </ul>
          )}
          <div>
            <p className="text-muted-foreground">
              {receiptCount} receipt{receiptCount === 1 ? '' : 's'} in {taxYear}
            </p>
            {receipts.length > 0 && (
              <ul className="mt-1 space-y-1">
                {receipts.slice(0, 10).map((receipt) => (
                  <li key={receipt.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    <span className="font-medium">{receipt.source}</span>
                    <span className="text-muted-foreground">{receipt.status}</span>
                    <span className="text-muted-foreground">{receipt.createdAt.slice(0, 10)}</span>
                    {receipt.thumbnailUrl ? (
                      <a className="underline" href={receipt.thumbnailUrl} target="_blank" rel="noreferrer">View</a>
                    ) : (
                      <Link className="underline" href="/receipts">Open receipts</Link>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>

      <div className="rounded-lg border bg-card p-4">
        <StepTitle>Step 4 · Vendor W-9s &amp; 1099 exports</StepTitle>
        <div className="space-y-3 text-sm">
          {vendors.length === 0 ? (
            <Empty>No vendors yet.</Empty>
          ) : (
            <ul className="space-y-2">
              {vendors.map((vendor) => {
                const sortedDocs = [...vendor.documents].sort((a, b) => {
                  if (a.fileType === 'W9' && b.fileType !== 'W9') return -1
                  if (b.fileType === 'W9' && a.fileType !== 'W9') return 1
                  return b.createdAt.localeCompare(a.createdAt)
                })
                return (
                  <li key={vendor.id}>
                    <Link className="font-medium underline" href={`/vendors/${vendor.id}`}>{vendor.name}</Link>
                    {sortedDocs.length === 0 ? (
                      <span className="ml-2 text-muted-foreground">No documents on file</span>
                    ) : (
                      <ul className="mt-1 space-y-0.5 pl-4">
                        {sortedDocs.map((doc) => (
                          <li key={doc.id} className="flex flex-wrap items-center gap-x-2">
                            <span className={doc.fileType === 'W9' ? 'font-semibold' : ''}>{doc.fileType}</span>
                            <a className="underline" href={doc.fileUrl} target="_blank" rel="noreferrer">{doc.fileName}</a>
                            {expiryBadge(doc.expiresAt)}
                          </li>
                        ))}
                      </ul>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          <p className="text-muted-foreground">
            Upload new vendor documents from the <Link className="underline" href="/vendors">vendor page</Link>.
          </p>
          {isTax1099Enabled && !report1099?.error && (
            <p>
              <a className="underline" href={`/api/finance/tax-1099/export?year=${taxYear}`}>Download 1099 CSV ({taxYear})</a>
            </p>
          )}
        </div>
      </div>

      <div className="rounded-lg border bg-card p-4">
        <StepTitle>Step 5 · Frozen workbooks &amp; issued reports</StepTitle>
        <div className="space-y-3 text-sm">
          {closes.length === 0 && financialSets.length === 0 ? (
            <Empty>No frozen workbooks or issued reports for {taxYear} yet.</Empty>
          ) : (
            <>
              {closes.flatMap((close) =>
                close.snapshots.map((snapshot) => (
                  <p key={snapshot.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    <Link className="font-medium underline" href={`/tax-close/${close.id}`}>Tax close {close.taxYear}</Link>
                    <span>Rev {snapshot.revision} · {snapshot.isDraft ? 'Draft' : 'Final'}</span>
                    <span className="text-muted-foreground">{snapshot.createdAt.slice(0, 10)}</span>
                    <a className="underline" href={`/api/finance/tax-close-export?snapshotId=${snapshot.id}`}>Download .xlsx</a>
                  </p>
                )),
              )}
              {financialSets.flatMap((set) =>
                set.snapshots.map((snapshot) => (
                  <p key={snapshot.id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
                    <Link className="font-medium underline" href={`/financial-statements/${set.id}`}>{set.entityName}</Link>
                    <span>Rev {snapshot.revision} · {snapshot.isDraft ? 'Draft' : 'Issued'}</span>
                    <span className="text-muted-foreground">{snapshot.createdAt.slice(0, 10)}</span>
                    <a className="underline" href={`/api/finance/statements-export?snapshotId=${snapshot.id}&format=pdf`}>Download PDF</a>
                    <a className="underline" href={`/api/finance/statements-export?snapshotId=${snapshot.id}&format=xlsx`}>Download .xlsx</a>
                  </p>
                )),
              )}
            </>
          )}
        </div>
      </div>

      <SavedAccountantHandoffsSection
        taxYear={taxYear}
        accounts={Object.entries(accountsById).map(([id, name]) => ({ id, name }))}
      />
    </section>
  )
}
