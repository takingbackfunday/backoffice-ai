import { auth } from '@clerk/nextjs/server'
import { notFound, redirect } from 'next/navigation'
import { Header } from '@/components/layout/header'
import { Sidebar } from '@/components/layout/sidebar'
import { StatementsClient } from '@/components/financial-statements/statements-client'
import { prisma } from '@/lib/prisma'
import { scopeOptions } from '@/lib/account-labels'
import { financialStatementsEnabled } from '@/lib/financial-statements/config'
import { financialStatements } from '@/lib/financial-statements/service'

export default async function FinancialStatementsPage() {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')
  if (!financialStatementsEnabled(userId)) notFound()

  const [sets, accounts, projects] = await Promise.all([
    financialStatements.listSets(userId),
    prisma.account.findMany({
      where: { userId },
      select: { id: true, name: true, currency: true, archivedAt: true },
      orderBy: { name: 'asc' },
    }),
    prisma.project.findMany({
      where: { userId },
      select: { id: true, name: true, type: true, accountingRole: true },
      orderBy: { name: 'asc' },
    }),
  ])

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col min-w-0">
        <Header title="Financial statements" />
        <main className="flex-1 p-6" role="main">
          <StatementsClient initialSets={sets} accounts={scopeOptions(accounts)} projects={projects} />
        </main>
      </div>
    </div>
  )
}
