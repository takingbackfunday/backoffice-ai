import { getTerminology } from '@/lib/terminology'
import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { Suspense } from 'react'
import { Sidebar } from '@/components/layout/sidebar'
import { Header } from '@/components/layout/header'
import { ProjectCreationWizard } from '@/components/projects/project-creation-wizard'
import { prisma } from '@/lib/prisma'
import { isBusinessType } from '@/lib/business-type'

export default async function NewProjectPage() {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const prefs = await prisma.userPreference.findUnique({ where: { userId }, select: { businessType: true } })
  if (!isBusinessType(prefs?.businessType)) redirect('/categories')

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col">
        <Header title={`New ${getTerminology(prefs.businessType)?.entitySingular ?? 'project'}`} />
        <main className="flex-1 p-6" role="main">
          <Suspense fallback={<div className="text-sm text-muted-foreground">Loading…</div>}>
            <ProjectCreationWizard businessType={prefs.businessType} />
          </Suspense>
        </main>
      </div>
    </div>
  )
}
