import { AssignmentLabelProvider } from '@/components/assignment-label'
import { assignmentLabel } from '@/lib/terminology'
import { Suspense } from 'react'
import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { Sidebar } from '@/components/layout/sidebar'
import { Header } from '@/components/layout/header'
import { RulesManager } from '@/components/rules/rules-manager'
import { RulesHealthPanel } from '@/components/rules/rules-health-panel'
import type { UserRule } from '@/components/rules/rule-types'
import type { PersistedSuggestion } from '@/components/rules/rules-agent'
import { prisma } from '@/lib/prisma'
import { seedDefaultCategories } from '@/lib/seed-categories'
import { parsePreferences } from '@/types/preferences'
import { resolveAiSettings } from '@/lib/ai-settings'
import { isBusinessType } from '@/lib/business-type'

export const metadata = { title: 'Rules — Backoffice AI' }

export default async function RulesPage() {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  // Fetch all data server-side in parallel — no client-side waterfall
  const [rules, projects, payees, categoryGroupsRaw, accounts, pendingSuggestions, prefRow] = await Promise.all([
    prisma.categorizationRule.findMany({
      where: { userId },
      include: {
        project: { select: { id: true, name: true } },
        categoryRef: { include: { group: true } },
        payee: true,
      },
      orderBy: { updatedAt: 'desc' },
    }),
    prisma.project.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.payee.findMany({
      where: { userId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.categoryGroup.findMany({
      where: { userId },
      include: { categories: { orderBy: { sortOrder: 'asc' } } },
      orderBy: { sortOrder: 'asc' },
    }),
    prisma.account.findMany({
      where: { userId },
      select: { id: true, name: true, currency: true },
      orderBy: { name: 'asc' },
    }),
    prisma.ruleSuggestion.findMany({
      where: { userId, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
    }),
    prisma.userPreference.findUnique({ where: { userId } }),
  ])

  // Seed categories if first visit, only for the stored typed choice.
  let categoryGroups = categoryGroupsRaw
  if (categoryGroups.length === 0 && isBusinessType(prefRow?.businessType)) {
    await seedDefaultCategories(userId, prisma, prefRow.businessType)
    categoryGroups = await prisma.categoryGroup.findMany({
      where: { userId },
      include: { categories: { orderBy: { sortOrder: 'asc' } } },
      orderBy: { sortOrder: 'asc' },
    })
  }

  const prefs = parsePreferences(prefRow?.data)

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col">
        <Header title="Rules" />
        <main className="flex-1 p-6 max-w-4xl" role="main">
          <AssignmentLabelProvider value={assignmentLabel(prefRow?.businessType, projects)} businessType={prefRow?.businessType}>
            <div className="mb-6">
              <h1 className="text-2xl font-bold">Rules</h1>
              <p className="text-sm text-muted-foreground mt-1">
                Rules automatically categorize transactions on import. Define conditions and the category, payee, or assignment to apply when they match.
              </p>
            </div>
            <Suspense>
              <RulesManager
                initialRules={rules.map((r): UserRule => ({
                  ...r,
                  // DB Json conditions are trusted shape-wise at this boundary.
                  conditions: r.conditions as UserRule['conditions'],
                  // Dual assignment shapes: canonical project/projectId (already
                  // on the Prisma row) beside the legacy workspace mirror.
                  project: r.project,
                  workspace: r.project,
                }))}
                initialProjects={projects}
                initialPayees={payees}
                initialAccounts={accounts}
                initialPendingSuggestions={pendingSuggestions.map((s): PersistedSuggestion => ({
                  ...s,
                  conditions: s.conditions as PersistedSuggestion['conditions'],
                  confidence: s.confidence as PersistedSuggestion['confidence'],
                  impact: s.impact as PersistedSuggestion['impact'],
                  totalAmount: Number(s.totalAmount),
                  // Canonical projectName beside the stored workspaceName column,
                  // and the legacy workspaceId mirror beside projectId.
                  projectName: s.workspaceName,
                  workspaceId: s.projectId,
                }))}
                initialCategoryGroups={categoryGroups.map((g) => ({
                  id: g.id,
                  name: g.name,
                  categories: g.categories.map((c) => ({ id: c.id, name: c.name })),
                }))}
                aiSuggestionsEnabled={resolveAiSettings(prefs).ruleSuggestions}
                aiNudgeDismissed={!!prefs.aiSuggestionsNudgeDismissed}
              />
            </Suspense>
            <div className="mt-8">
              <RulesHealthPanel accounts={accounts} />
            </div>
          </AssignmentLabelProvider>
        </main>
      </div>
    </div>
  )
}
