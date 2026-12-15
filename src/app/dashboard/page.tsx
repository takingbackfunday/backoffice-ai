import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { prisma } from '@/lib/prisma'
import { Sidebar } from '@/components/layout/sidebar'
import { DashboardClient } from '@/components/dashboard/dashboard-client'
import { parsePreferences } from '@/types/preferences'
import { isDashboardCurrency, DEFAULT_CURRENCY } from '@/lib/currency'
import type { DashboardCurrency } from '@/lib/currency'
import { isLegacyDualViewActive } from '@/lib/domain/legacy-view'

async function getDefaultCurrency(userId: string): Promise<DashboardCurrency> {
  const earliest = await prisma.account.findFirst({
    where: { userId },
    orderBy: { createdAt: 'asc' },
    select: { currency: true },
  })
  const c = earliest?.currency?.toUpperCase() ?? DEFAULT_CURRENCY
  return isDashboardCurrency(c) ? c : DEFAULT_CURRENCY
}

export default async function DashboardPage() {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const prefs = await prisma.userPreference.findUnique({ where: { userId } })
  if (!prefs?.businessType) redirect('/categories')
  const data = parsePreferences(prefs.data)
  delete (data as Record<string, unknown>).businessType

  let currency = data.dashboardCurrency
  if (!currency) {
    currency = await getDefaultCurrency(userId)
    // Persist the detected default so subsequent loads skip the account query
    await prisma.userPreference.upsert({
      where: { userId },
      update: { data: { ...data, dashboardCurrency: currency } as never },
      create: { userId, data: { dashboardCurrency: currency } as never },
    })
  }
  const legacyDualView = await isLegacyDualViewActive(prisma, userId)

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col min-w-0">
        <DashboardClient initialCurrency={currency} legacyDualView={legacyDualView} />
      </div>
    </div>
  )
}
