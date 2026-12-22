import { auth, clerkClient } from '@clerk/nextjs/server'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { changeSetOrigin } from '@/lib/finance/ledger-change-sets/config'
import { LedgerChangeSetError, proposalId, type Values } from '@/lib/finance/ledger-change-sets/policy'
import { changeSets } from '@/lib/finance/ledger-change-sets/server'
import { canUseFinance, FINANCE_READ } from '@/lib/mcp/finance-access'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'
import { ReviewActions } from './review-actions'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function Category({ value }: { value: Values }) {
  return <>
    {value.categoryName ?? 'No current category'}
    {value.categoryId !== null && <code className="block text-xs break-all">{value.categoryId}</code>}
    <span className="block text-xs whitespace-pre-wrap break-words">
      Legacy: {value.legacyCategory === null ? 'None' : JSON.stringify(value.legacyCategory)}
    </span>
  </>
}

function Project({ value }: { value: Values & { projectId?: string | null } }) {
  // Canonical `projectId` wins whenever present (explicit null = unassigned);
  // the legacy `workspaceId` mirror only fills an absent canonical key.
  const projectId = (Object.hasOwn(value, 'projectId') ? value.projectId : value.workspaceId) ?? null
  return <>
    {value.projectName ?? 'Unassigned'}
    {projectId !== null && <code className="block text-xs break-all">{projectId}</code>}
  </>
}

const messages = {
  applied: 'Applied. This page is the receipt for the ledger changes below.',
  discarded: 'Discarded. This proposal did not edit the ledger.',
  expired: 'Expired. This proposal did not edit the ledger. Ask for a new proposal to try again.',
  pending: 'Compare every row below before approving. Approval applies all of these changes together.',
}
const headings = ['Account', 'Date (UTC)', 'Signed amount', 'Transaction ID', 'Category before', 'Category after', 'Project before', 'Project after']

function UnavailableReview() {
  return <main className="mx-auto max-w-5xl space-y-4 p-6">
    <h1 className="text-2xl font-semibold">Ledger change set</h1>
    <p role="alert">This proposal could not be verified. Reload this page to check again. No edits can be approved from this view.</p>
    <Link className="underline" href="/transactions">Back to transactions</Link>
  </main>
}

export default async function LedgerChangeSetPage({ params }: { params: Promise<{ id: string }> }) {
  const { userId, sessionId } = await auth({ acceptsToken: 'session_token' }).catch(() => ({ userId: null, sessionId: null }))
  if (!userId || !sessionId) redirect('/sign-in')
  const id = proposalId.safeParse((await params).id)
  if (!changeSetOrigin() || !id.success) notFound()
  const user = await clerkClient().then(client => client.users.getUser(userId)).catch(() => null)
  if (!user) return <UnavailableReview />
  if (!canUseFinance([FINANCE_READ], false, user.publicMetadata.role)) notFound()

  let review: Awaited<ReturnType<typeof changeSets.review>>
  try {
    review = await changeSets.review(userId, id.data)
  } catch (error) {
    if (error instanceof LedgerChangeSetError && error.status === 404) notFound()
    return <UnavailableReview />
  }

  const { summary, rows, isStale, reviewVersion, groups } = review
  const pending = summary.status === 'pending'
  const paused = !!groups && !closeVelocityEnabled()
  return <main className="mx-auto max-w-screen-xl space-y-4 p-6">
    <Link className="underline" href="/transactions">Back to transactions</Link>
    <h1 className="text-2xl font-semibold">{groups ? 'Property attribution review' : 'Ledger change set'}</h1>
    <p>{pending && isStale ? 'This review is stale. It cannot be applied. Discard it or ask for a new proposal.' : messages[summary.status]}</p>
    {groups && <p>Only projects change. Categories stay as they are and invoice matching does not run.</p>}
    {pending && paused && <p>Attribution approval is currently disabled. You can still discard this proposal.</p>}
    <p>{summary.selectedCount} selected · {summary.changedCount} changed · {summary.selectedCount - summary.changedCount} unchanged (not edited)</p>
    <p>Expires: <time dateTime={summary.expiresAt}>{summary.expiresAt} (UTC)</time></p>
    {summary.resolvedAt && <p>Resolved: <time dateTime={summary.resolvedAt}>{summary.resolvedAt} (UTC)</time></p>}
    <p>There is no automatic undo. Use this receipt as a reference if you need to make a manual correction.</p>
    {groups ? groups.map(({ project, rows }) => <section key={project.id} className="space-y-2">
      <h2 className="text-lg font-semibold">To {project.name} ({rows.length})</h2>
      <code className="break-all text-xs">{project.id}</code>
      <div className="overflow-x-auto rounded-md border" tabIndex={0} role="region" aria-label={`Changes to ${project.name}`}>
        <table className="w-full border-collapse text-left text-sm">
          <thead><tr>{['Account', 'Date (UTC)', 'Signed amount', 'Transaction ID', 'Project before', 'Evidence'].map(heading =>
            <th key={heading} scope="col" className="p-3">{heading}</th>)}</tr></thead>
          <tbody>{rows.map(row => <tr key={row.id} className="border-t align-top [&>td]:p-3">
            <td>{row.accountName}</td>
            <td><time dateTime={row.date}>{row.date.slice(0, 10)}</time></td>
            <td className="whitespace-nowrap tabular-nums">{row.amount} {row.currency}</td>
            <td><code className="break-all">{row.id}</code></td>
            <td><Project value={row.before} /></td>
            <td>{row.confidence === 'HIGH' ? 'High' : 'Medium'} confidence. {row.evidence.join(' ')}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </section>) : <div className="overflow-x-auto rounded-md border" tabIndex={0} role="region" aria-label="Changed transactions">
      <table className="w-full border-collapse text-left text-sm">
        <thead><tr>{headings.map(heading => <th key={heading} scope="col" className="p-3">{heading}</th>)}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.id} className="border-t align-top [&>td]:p-3">
          <td>{row.accountName}</td>
          <td><time dateTime={row.date}>{row.date}</time></td>
          <td className="whitespace-nowrap tabular-nums">{row.amount} {row.currency}</td>
          <td><code className="break-all">{row.id}</code></td>
          <td><Category value={row.before} /></td>
          <td><Category value={row.after} /></td>
          <td><Project value={row.before} /></td>
          <td><Project value={row.after} /></td>
        </tr>)}</tbody>
      </table>
    </div>}
    {pending && <ReviewActions id={summary.id} reviewVersion={reviewVersion} canApply={!isStale && !paused} />}
  </main>
}
