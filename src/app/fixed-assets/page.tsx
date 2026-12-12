import { auth } from '@clerk/nextjs/server'
import { redirect, notFound } from 'next/navigation'
import { PageShell } from '@/components/layout/page-shell'
import { prisma } from '@/lib/prisma'
import { fixedAssets as fixedAssetsService } from '@/lib/fixed-assets/server'
import { propertyAccountingEnabled } from '@/lib/tax-close/proration-service'
import { FixedAssetsClient } from '@/components/fixed-assets/fixed-assets-client'

export default async function FixedAssetsPage() {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')
  if (!propertyAccountingEnabled()) notFound()

  const [assets, workspaces, capitalCategories] = await Promise.all([
    fixedAssetsService.listFixedAssets(userId),
    prisma.workspace.findMany({ where: { userId }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    prisma.category.findMany({
      where: { userId, statementRole: 'CAPITAL_PURCHASE' },
      select: { id: true, name: true }, orderBy: { name: 'asc' },
    }),
  ])

  return (
    <PageShell breadcrumb={[{ label: 'Fixed assets' }]}>
      <FixedAssetsClient
        initialAssets={assets}
        workspaces={workspaces}
        capitalCategories={capitalCategories}
      />
    </PageShell>
  )
}
