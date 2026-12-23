import { auth } from '@clerk/nextjs/server'
import { notFound, redirect } from 'next/navigation'
import { reviewPilotEnabled } from '@/lib/domain/review-pilot'
import { prisma } from '@/lib/prisma'
import { assignmentContext } from '@/lib/business-type'
import { bankImportEnabledForUser } from '@/lib/bank-import/flags'
import { UploadPageClient } from '@/components/upload/upload-page-client'
import { Sidebar } from '@/components/layout/sidebar'

export const metadata = { title: 'Import transactions — Backoffice AI' }

export default async function UploadPage({
  searchParams,
}: {
  searchParams: Promise<{ onboarding?: string; bankImport?: string; accountId?: string; reviewId?: string }>
}) {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const { onboarding, bankImport, accountId, reviewId } = await searchParams
  const enabled = reviewPilotEnabled()
  if (reviewId !== undefined && (!enabled || !reviewId)) notFound()
  const review = reviewId ? await prisma.financialReview.findFirst({ where: { userId, id: reviewId },
    select: { accountIds: true, periodLabel: true } }) : null
  if (reviewId && (!review || (accountId && !review.accountIds.includes(accountId)))) notFound()

  // Upload destinations are active accounts only — including inside a review,
  // whose scope may contain accounts archived since it was created. Archived
  // accounts remain valid history elsewhere; they are just not loaded here.
  const [assignments, accounts] = await Promise.all([assignmentContext(userId), prisma.account.findMany({
    where: { userId, archivedAt: null, ...(review && { id: { in: review.accountIds } }) },
    include: { institution: true },
    orderBy: { createdAt: 'desc' },
  })])

  return (
    <UploadPageClient
      sidebar={<Sidebar />}
      reviewEnabled={enabled}
      reviewId={reviewId}
      reviewLabel={review?.periodLabel}
      assignments={assignments}
      initialAccounts={accounts.map((a) => ({
        id: a.id,
        name: a.name,
        currency: a.currency,
        type: a.type,
        archivedAt: a.archivedAt?.toISOString() ?? null,
        institution: { name: a.institution.name },
      }))}
      onboarding={onboarding === '1'}
      bankImportId={bankImport}
      bankImportEnabled={bankImportEnabledForUser(userId)}
      // Raw link target: the client preselects it only if still active and
      // otherwise shows a stale-selection message (archived ids are absent
      // from the filtered account list loaded above).
      initialAccountId={accountId}
    />
  )
}
