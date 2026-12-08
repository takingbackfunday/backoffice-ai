import { auth, clerkClient } from '@clerk/nextjs/server'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { ledgerSplitsEnabled } from '@/lib/ledger/splits-config'
import { debtSplitBatchStore } from '@/lib/debts/batch-server'
import { DebtSplitError, debtSplitBatchId } from '@/lib/debts/policy'
import { canUseFinance, FINANCE_READ } from '@/lib/mcp/finance-access'
import { centsToString } from '@/lib/tax-close/types'
import { ReviewActions } from './review-actions'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const messages = {
  applied: 'Applied. These payments now carry the split lines below.',
  discarded: 'Discarded. This proposal did not edit the ledger.',
  expired: 'Expired. This proposal did not edit the ledger. Ask for a new proposal to try again.',
  pending: 'Compare every proposed line below before approving. Approval applies all of these splits together.',
}

function UnavailableReview() {
  return <main className="mx-auto max-w-5xl space-y-4 p-6">
    <h1 className="text-2xl font-semibold">Debt payment split review</h1>
    <p role="alert">This proposal could not be verified. Reload this page to check again. No edits can be approved from this view.</p>
    <Link className="underline" href="/transactions">Back to transactions</Link>
  </main>
}

const money = (cents: number) => `$${centsToString(cents)}`

export default async function DebtSplitBatchPage({ params }: { params: Promise<{ id: string }> }) {
  const { userId, sessionId } = await auth({ acceptsToken: 'session_token' }).catch(() => ({ userId: null, sessionId: null }))
  if (!userId || !sessionId) redirect('/sign-in')
  const id = debtSplitBatchId.safeParse((await params).id)
  if (!ledgerSplitsEnabled() || !id.success) notFound()
  const user = await clerkClient().then(client => client.users.getUser(userId)).catch(() => null)
  if (!user) return <UnavailableReview />
  if (!canUseFinance([FINANCE_READ], false, user.publicMetadata.role)) notFound()

  let review: Awaited<ReturnType<typeof debtSplitBatchStore.review>>
  try {
    review = await debtSplitBatchStore.review(userId, id.data)
  } catch (error) {
    if (error instanceof DebtSplitError && error.status === 404) notFound()
    return <UnavailableReview />
  }

  const { summary, reviewVersion, payload, isStale } = review
  const pending = summary.status === 'pending'
  const { meta } = payload

  return <main className="mx-auto max-w-screen-xl space-y-4 p-6">
    <Link className="underline" href="/transactions">Back to transactions</Link>
    <h1 className="text-2xl font-semibold">Debt payment split review — {payload.debtLabel}</h1>
    <p>{pending && isStale ? 'This review is stale. It cannot be applied. Discard it or ask for a new proposal.' : messages[summary.status]}</p>
    <p>
      {summary.selectedCount} payments · mode {meta.mode}
      {meta.anchorFromDate && meta.anchorToDate ? ` · anchors ${meta.anchorFromDate} → ${meta.anchorToDate}` : ''}
      {meta.windowPrincipalCents !== null && meta.windowInterestCents !== null
        ? ` · principal ${money(meta.windowPrincipalCents)} · interest ${money(meta.windowInterestCents)}`
        : ''}
      {meta.interest1098Cents !== null ? ` · 1098 interest ${money(meta.interest1098Cents)} (true-up ${meta.trueUpAdjustmentCents !== null && meta.trueUpAdjustmentCents >= 0 ? '+' : ''}${meta.trueUpAdjustmentCents !== null ? money(meta.trueUpAdjustmentCents) : ''})` : ''}
    </p>
    <p>Expires: <time dateTime={summary.expiresAt}>{summary.expiresAt} (UTC)</time></p>
    {summary.resolvedAt && <p>Resolved: <time dateTime={summary.resolvedAt}>{summary.resolvedAt} (UTC)</time></p>}
    <p>There is no automatic undo. Reverse a split later from the transaction&apos;s split editor if needed.</p>

    <div className="overflow-x-auto rounded-md border" tabIndex={0} role="region" aria-label="Proposed debt payment splits">
      <table className="w-full border-collapse text-left text-sm">
        <thead><tr>{['Date (UTC)', 'Description', 'Payment', 'Proposed lines', 'Transaction ID'].map(heading =>
          <th key={heading} scope="col" className="p-3">{heading}</th>)}</tr></thead>
        <tbody>{payload.rows.map(row => <tr key={row.transactionId} className="border-t align-top [&>td]:p-3">
          <td className="whitespace-nowrap"><time dateTime={row.date}>{row.date.slice(0, 10)}</time></td>
          <td>{row.description}{row.odd && <span className="block text-xs font-medium text-amber-700">Extra/odd payment</span>}</td>
          <td className="whitespace-nowrap tabular-nums">{row.amount} {row.currency}</td>
          <td>
            {row.lines.map((line, index) => (
              <span key={index} className="block whitespace-nowrap">
                {line.kind === 'PRINCIPAL' ? 'Principal' : 'Interest'} {money(line.amountCents)} — {line.categoryName ?? 'No category'}
                {line.projectName ? ` · ${line.projectName}` : ''}
              </span>
            ))}
          </td>
          <td><code className="break-all">{row.transactionId}</code></td>
        </tr>)}</tbody>
      </table>
    </div>
    {pending && <ReviewActions id={summary.id} reviewVersion={reviewVersion} canApply={!isStale} />}
  </main>
}
