import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { Sidebar } from '@/components/layout/sidebar'
import { Header } from '@/components/layout/header'
import { TaxCloseClient } from '@/components/tax-close/tax-close-client'
import { prisma } from '@/lib/prisma'
import { listTaxCloses } from '@/lib/tax-close/service'
import { scopeOptions } from '@/lib/account-labels'

export default async function TaxClosePage() {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const [closes, accounts, projects] = await Promise.all([
    listTaxCloses(userId),
    prisma.account.findMany({
      where: { userId },
      select: { id: true, name: true, currency: true, archivedAt: true },
      orderBy: { name: 'asc' },
    }),
    prisma.project.findMany({
      where: { userId, type: 'PROPERTY' },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
  ])

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col min-w-0">
        <Header title="Rental tax close" />
        <main className="flex-1 p-6" role="main">
          <TaxCloseClient
            initialCloses={closes}
            accounts={scopeOptions(accounts)}
            projects={projects}
          />
        </main>
      </div>
    </div>
  )
}
