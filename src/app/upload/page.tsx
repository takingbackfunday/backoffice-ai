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

  const [assignments, accounts] = await Promise.all([assignmentContext(userId), prisma.account.findMany({
    where: { userId, ...(review && { id: { in: review.accountIds } }) },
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
        institution: { name: a.institution.name },
      }))}
      onboarding={onboarding === '1'}
      bankImportId={bankImport}
      bankImportEnabled={bankImportEnabledForUser(userId)}
      initialAccountId={accountId}
    />
  )
}
