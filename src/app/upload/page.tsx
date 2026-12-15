import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { assignmentContext } from '@/lib/business-type'
import { bankImportEnabledForUser } from '@/lib/bank-import/flags'
import { UploadPageClient } from '@/components/upload/upload-page-client'

export const metadata = { title: 'Import transactions — Backoffice AI' }

export default async function UploadPage({
  searchParams,
}: {
  searchParams: Promise<{ onboarding?: string; bankImport?: string; accountId?: string }>
}) {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const { onboarding, bankImport, accountId } = await searchParams

  const [assignments, accounts] = await Promise.all([assignmentContext(userId), prisma.account.findMany({
    where: { userId },
    include: { institution: true },
    orderBy: { createdAt: 'desc' },
  })])

  return (
    <UploadPageClient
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
