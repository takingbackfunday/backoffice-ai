import { auth, clerkClient } from '@clerk/nextjs/server'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { propertyChangeOrigin } from '@/lib/finance/property-changes/config'
import { intentIdSchema, PropertyChangeError, type Payload } from '@/lib/finance/property-changes/policy'
import { propertyChanges } from '@/lib/finance/property-changes/server'
import { canUseFinance, FINANCE_READ } from '@/lib/mcp/finance-access'
import { ReviewActions } from './review-actions'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function ProjectName({ projectId, projectName }: { projectId: string | null; projectName: string | null }) {
  return <>
    {projectName ?? 'No project'}
    {projectId !== null && <code className="block text-xs break-all">{projectId}</code>}
  </>
}

const messages = {
  applied: 'Applied. This page is the receipt for the property change below.',
  discarded: 'Discarded. This change did not edit the transaction.',
  expired: 'Expired. This change did not edit the transaction. Preview a new change to try again.',
  pending: 'Compare the before and after values below before approving. Approval moves only this transaction.',
}

function UnavailableReview() {
  return <main className="mx-auto max-w-5xl space-y-4 p-6">
    <h1 className="text-2xl font-semibold">Property change</h1>
    <p role="alert">This property change could not be verified. Reload this page to check again. No edits can be approved from this view.</p>
    <Link className="underline" href="/transactions">Back to transactions</Link>
  </main>
}

export default async function PropertyChangePage({ params }: { params: Promise<{ id: string }> }) {
  const { userId, sessionId } = await auth({ acceptsToken: 'session_token' }).catch(() => ({ userId: null, sessionId: null }))
  if (!userId || !sessionId) redirect('/sign-in')
  const id = intentIdSchema.safeParse((await params).id)
  if (!propertyChangeOrigin() || !id.success) notFound()
  const user = await clerkClient().then(client => client.users.getUser(userId)).catch(() => null)
  if (!user) return <UnavailableReview />
  if (!canUseFinance([FINANCE_READ], false, user.publicMetadata.role)) notFound()

  let review: Awaited<ReturnType<typeof propertyChanges.review>>
  try {
    review = await propertyChanges.review(userId, id.data)
  } catch (error) {
    if (error instanceof PropertyChangeError && error.status === 404) notFound()
    return <UnavailableReview />
  }

  const { summary, payload, isStale, reviewVersion } = review
  const pending = summary.status === 'pending'
  const closeImpact: Payload['closeImpact'] = payload.closeImpact
  return <main className="mx-auto max-w-3xl space-y-4 p-6">
    <Link className="underline" href="/transactions">Back to transactions</Link>
    <h1 className="text-2xl font-semibold">Property change</h1>
    <p>{pending && isStale ? 'This review is stale. It cannot be applied. Discard it or preview a new change.' : messages[summary.status]}</p>
    <dl className="space-y-2 rounded-md border p-4">
      <div className="flex justify-between gap-4"><dt className="font-medium">Transaction</dt><dd><code className="break-all">{payload.transactionId}</code></dd></div>
      <div className="flex justify-between gap-4"><dt className="font-medium">Account</dt><dd>{payload.accountName}</dd></div>
      <div className="flex justify-between gap-4"><dt className="font-medium">Date (UTC)</dt><dd><time dateTime={payload.date}>{payload.date.slice(0, 10)}</time></dd></div>
      <div className="flex justify-between gap-4"><dt className="font-medium">Signed amount</dt><dd className="tabular-nums">{payload.amount} {payload.currency}</dd></div>
      <div className="flex justify-between gap-4"><dt className="font-medium">Project before</dt><dd><ProjectName projectId={payload.before.projectId} projectName={payload.before.projectName} /></dd></div>
      <div className="flex justify-between gap-4"><dt className="font-medium">Project after</dt><dd><ProjectName projectId={payload.after.projectId} projectName={payload.after.projectName} /></dd></div>
      <div className="flex justify-between gap-4"><dt className="font-medium">Side effects</dt><dd>{payload.sideEffects}</dd></div>
    </dl>
    <section aria-label="Tax-close impact" className="space-y-2">
      <h2 className="text-lg font-semibold">Tax-close impact</h2>
      {closeImpact.length === 0
        ? <p>No owned DRAFT tax close includes this transaction.</p>
        : <ul className="list-disc space-y-1 pl-5">
            {closeImpact.map(entry => <li key={entry.closeId}>
              Close {entry.closeId} ({entry.taxYear}) — active allocation: {entry.allocationProjects.length === 0
                ? 'no project assigned in the allocation'
                : entry.allocationProjects.map(p => p.projectName ?? p.projectId).join(', ')}
            </li>)}
          </ul>}
      <p className="text-sm text-muted-foreground">The tax-close allocation is unchanged by this move; the source row and the allocation may disagree after applying. Review the allocation separately if needed.</p>
    </section>
    <p>Expires: <time dateTime={summary.expiresAt}>{summary.expiresAt} (UTC)</time></p>
    {summary.resolvedAt && <p>Resolved: <time dateTime={summary.resolvedAt}>{summary.resolvedAt} (UTC)</time></p>}
    <p>There is no automatic undo. To correct, preview a new change back to the previous project. If you then want invoice matching, use a separate explicit action — this change never runs matching.</p>
    {pending && <ReviewActions id={summary.id} reviewVersion={reviewVersion} canApply={!isStale} />}
  </main>
}
