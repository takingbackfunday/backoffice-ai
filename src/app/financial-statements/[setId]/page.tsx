import { auth } from '@clerk/nextjs/server'
import { notFound, redirect } from 'next/navigation'
import { Header } from '@/components/layout/header'
import { Sidebar } from '@/components/layout/sidebar'
import { StatementsRail } from '@/components/financial-statements/statements-rail'
import { prisma } from '@/lib/prisma'
import { resolveIsTenantRole } from '@/lib/role-guard'
import { scopeOptions } from '@/lib/account-labels'
import { financialStatementsEnabled } from '@/lib/financial-statements/config'
import { FinancialStatementsError, financialStatements } from '@/lib/financial-statements/service'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'

export default async function FinancialStatementsSetPage({ params }: { params: Promise<{ setId: string }> }) {
  const { setId } = await params
  const { userId, sessionClaims } = await auth({ acceptsToken: 'session_token' })
  if (!userId) redirect('/sign-in')
  if (!financialStatementsEnabled(userId) || await resolveIsTenantRole(userId, sessionClaims)) notFound()

  let initial
  try {
    initial = await financialStatements.previewStatements(userId, setId)
  } catch (error) {
    if (error instanceof FinancialStatementsError && error.status === 404) notFound()
    throw error
  }

  const [accounts, projects] = await Promise.all([
    prisma.account.findMany({
      where: { userId },
      select: { id: true, name: true, currency: true, type: true, archivedAt: true },
      orderBy: { name: 'asc' },
    }),
    prisma.project.findMany({
      where: { userId },
      select: { id: true, name: true, slug: true, type: true },
      orderBy: { name: 'asc' },
    }),
  ])

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col min-w-0">
        <Header title="Financial statements" />
        <main className="flex-1 p-6" role="main">
          <StatementsRail
            initial={initial}
            accounts={scopeOptions(accounts).map(account => ({
              id: account.id, name: account.name, currency: account.currency,
              kind: account.type === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'CASH',
            }))}
            projects={projects}
            enableRoleBatch={closeVelocityEnabled()}
          />
        </main>
      </div>
    </div>
  )
}
