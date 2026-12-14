import { auth } from '@clerk/nextjs/server'
import { redirect } from 'next/navigation'
import { Sidebar } from '@/components/layout/sidebar'
import { Header } from '@/components/layout/header'
import { CategoryManager } from '@/components/categories/category-manager'
import { BusinessTypePicker } from '@/components/categories/business-type-picker'
import { prisma } from '@/lib/prisma'
import { getCategoryCounts } from '@/lib/seed-categories'
import { isBusinessType } from '@/lib/business-type'
import { ResetCategoriesButton } from '@/components/categories/reset-categories-button'

export default async function CategoriesPage() {
  const { userId } = await auth()
  if (!userId) redirect('/sign-in')

  const [groups, prefs] = await Promise.all([
    prisma.categoryGroup.findMany({
      where: { userId },
      include: {
        categories: {
          orderBy: { sortOrder: 'asc' },
          include: { _count: { select: { transactions: true } } },
        },
      },
      orderBy: { sortOrder: 'asc' },
    }),
    prisma.userPreference.findUnique({ where: { userId } }),
  ])

  const businessType = isBusinessType(prefs?.businessType) ? prefs.businessType : null
  const hasBusinessType = businessType !== null

  return (
    <div className="flex min-h-screen">
      <Sidebar />
      <div className="flex flex-1 flex-col">
        <Header title="Categories" />
        <main className="flex-1 p-3" role="main">
          {!hasBusinessType ? (
            <>
              {groups.length > 0 && (
                <p className="mx-auto max-w-2xl text-xs text-muted-foreground pt-4">
                  Choose how you use Backoffice to continue. Your existing categories, transactions and projects are preserved.
                </p>
              )}
              <BusinessTypePicker counts={getCategoryCounts()} />
            </>
          ) : (
            <>
              <div className="mb-2 flex items-center justify-between">
                <p className="text-xs text-muted-foreground">
                  Manage your category groups and categories. Click a name to rename it.
                  <span className="ml-2 text-xs text-muted-foreground/70">
                    ({businessType === 'freelance'
                      ? 'Schedule C'
                      : businessType === 'property'
                        ? 'Schedule E'
                        : 'Personal finance'})
                  </span>
                </p>
                <ResetCategoriesButton />
              </div>
              <CategoryManager initialGroups={groups} />
            </>
          )}
        </main>
      </div>
    </div>
  )
}
