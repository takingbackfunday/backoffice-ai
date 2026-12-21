import { auth } from '@clerk/nextjs/server'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { allocationBatches } from '@/lib/tax-close/allocation-batch-server'
import { allocationDisplayLabels } from '@/lib/tax-close/display-labels'
import { TaxCloseServiceError } from '@/lib/tax-close/service'
import { centsToString } from '@/lib/tax-close/types'
import { BatchActions } from './batch-actions'
import { projectIdOf } from '@/lib/project-display'

export const dynamic = 'force-dynamic'

const messages = {
  pending: 'Review every row before approving. Changes apply together or not at all.',
  expired: 'This proposal expired without changing any allocations.',
  discarded: 'This proposal was discarded without changing any allocations.',
  applied: 'These allocations were applied. Reverting restores the previous allocation (or marks it unresolved) only where this batch’s allocation is still active.',
  reverted: 'This batch was reverted. Later allocation changes were not overwritten.',
}
const label = (value: string) => value.replaceAll('_', ' ').toLowerCase()

type Review = Awaited<ReturnType<typeof allocationBatches.review>>

/** Every ID the review screen resolves to an owner-facing name. */
function referencedIds(review: Review) {
  const transactionIds = new Set<string>()
  const accountIds = new Set<string>()
  const categoryIds = new Set<string>()
  const projectIds = new Set<string>()
  for (const { sourceFingerprint: [transactionId, accountId, , , , categoryId, projectId], line } of review.rows) {
    transactionIds.add(transactionId)
    accountIds.add(accountId)
    if (categoryId) categoryIds.add(categoryId)
    if (projectId) projectIds.add(projectId)
    const lineProjectId = projectIdOf(line)
    if (lineProjectId) projectIds.add(lineProjectId)
  }
  for (const group of review.groups) {
    categoryIds.add(group.categoryId)
    const groupProjectId = projectIdOf(group)
    if (groupProjectId) projectIds.add(groupProjectId)
  }
  for (const item of review.exceptions) transactionIds.add(item.transactionId)
  return { accountIds: [...accountIds], categoryIds: [...categoryIds], projectIds: [...projectIds], transactionIds: [...transactionIds] }
}

export default async function AllocationBatchPage({ params }: { params: Promise<{ closeId: string; batchId: string }> }) {
  const { userId, sessionId } = await auth({ acceptsToken: 'session_token' })
  if (!userId || !sessionId) redirect('/sign-in')
  const { closeId, batchId } = await params
  const back = `/tax-close/${encodeURIComponent(closeId)}`
  const review = await allocationBatches.review(userId, closeId, batchId).catch(error => {
    if (error instanceof TaxCloseServiceError && error.status === 404) notFound()
    if (error instanceof TaxCloseServiceError && error.status === 409) return null
    throw error
  })
  const names = review ? await allocationDisplayLabels(userId, referencedIds(review)) : null
  return <main className="mx-auto max-w-screen-xl space-y-4 p-6">
    <Link href={back} className="underline">Back to tax close</Link>
    <h1 className="text-2xl font-semibold">Allocation batch review</h1>
    {!review ? <p role="alert">This proposal could not be verified. No changes can be approved from this page.</p> : <>
      <p role="status">{review.isStale ? 'Rows or their evidence changed. Discard this batch and preview again.' : messages[review.summary.status]}</p>
      <p>{review.summary.selectedCount} allocation rows · {review.summary.exceptionCount} excluded from this proposal</p>
      <p className="text-sm">{review.summary.resolvedAt ? `Resolved: ${review.summary.resolvedAt}` : `Expires: ${review.summary.expiresAt}`}{review.summary.revertedAt && ` · Reverted: ${review.summary.revertedAt}`}</p>
      <ul className="list-disc space-y-1 pl-5" aria-label="Batch totals">
        {review.groups.map(group => <li key={JSON.stringify([group.treatment, projectIdOf(group), group.categoryId, group.currency, group.offset])}>
          {label(group.treatment)}{group.offset ? ' (offset)' : ''} · {projectIdOf(group) ? names?.project.get(projectIdOf(group) as string) ?? '—' : 'Unassigned'} · <span title={group.categoryId}>Category {names?.category.get(group.categoryId) ?? '—'}</span> · {group.count} rows · {group.currency} {centsToString(group.signedCents)}
        </li>)}
      </ul>
      <div className="overflow-x-auto rounded border" tabIndex={0} role="region" aria-label="Reviewed allocation rows">
        <table className="w-full text-left text-sm">
          <thead><tr>{['Transaction', 'Account', 'Date (UTC)', 'Signed amount', 'Category', 'Source project', 'Treatment', 'Allocation project', 'Filing owner', 'Prior version'].map(heading =>
            <th key={heading} scope="col" className="p-3">{heading}</th>)}</tr></thead>
          <tbody>{review.rows.map(({ sourceFingerprint: [id, account, date, amount, , category, sourceProject, version], line, currency, offset }) =>
            <tr className="border-t align-top [&>td]:p-3" key={id}>
              <td className="max-w-xs break-words" title={id}>{names?.transaction.get(id) ?? '—'}</td>
              <td title={account}>{names?.account.get(account) ?? '—'}</td>
              <td>{date}</td>
              <td className="whitespace-nowrap">{currency} {centsToString(amount)}</td>
              <td title={category ?? undefined}>{category ? names?.category.get(category) ?? '—' : '—'}</td>
              <td title={sourceProject ?? undefined}>{sourceProject ? names?.project.get(sourceProject) ?? '—' : '—'}</td>
              <td title={line.depositRef ? `Deposit ${line.depositRef}` : undefined}>{label(line.treatment)}{offset ? ' (offset)' : ''}</td>
              <td title={projectIdOf(line) ?? undefined}>{projectIdOf(line) ? names?.project.get(projectIdOf(line) as string) ?? '—' : '—'}</td>
              <td>{line.filingOwner ?? '—'}</td>
              <td>{version === null ? 'None' : `v${version}`}</td>
            </tr>)}</tbody>
        </table>
      </div>
      {review.exceptions.length > 0 && <section><h2 className="font-semibold">Exceptions (not applied)</h2><ul>
        {review.exceptions.map(item => <li key={item.transactionId}><span title={item.transactionId}>{names?.transaction.get(item.transactionId) ?? '—'}</span> · {item.currency} {centsToString(item.amountCents)} · {label(item.reason)}{item.warningCodes && ` — ${item.warningCodes.map(label).join(', ')}`}</li>)}
      </ul></section>}
      <BatchActions closeId={closeId} batchId={batchId} reviewVersion={review.reviewVersion} status={review.summary.status} isStale={review.isStale} />
    </>}
  </main>
}
