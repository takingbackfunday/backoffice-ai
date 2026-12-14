import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { ok, unauthorized, serverError, periodLockResponse } from '@/lib/api-response'
import { seedDefaultCategories } from '@/lib/seed-categories'
import { isBusinessType } from '@/lib/business-type'
import { logger } from '@/lib/log'

export async function POST() {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    // 1. Null out categoryId on all transactions
    await prisma.transaction.updateMany({
      where: { account: { userId }, categoryId: { not: null } },
      data: { categoryId: null, category: null },
    })

    // 1b. Split lines carry their own categories (FK Restrict); clear them
    // before the categories are deleted so the reset stays whole.
    await prisma.transactionSplit.updateMany({
      where: { transaction: { account: { userId } }, categoryId: { not: null } },
      data: { categoryId: null },
    })

    // 2. Delete rule suggestions (reference old categories)
    await prisma.ruleSuggestion.deleteMany({ where: { userId } })

    // 3. Delete categorization rules (reference old categories)
    await prisma.categorizationRule.deleteMany({ where: { userId } })

    // 4. Delete categories (FK constraint — must go before groups)
    await prisma.category.deleteMany({ where: { userId } })

    // 5. Delete category groups
    await prisma.categoryGroup.deleteMany({ where: { userId } })

    // 6. Re-seed defaults for the stored typed choice; never clear/switch the
    //    choice itself. Unresolved legacy owners (null) keep history and pick first.
    const prefs = await prisma.userPreference.findUnique({ where: { userId } })
    if (prefs && isBusinessType(prefs.businessType)) {
      await seedDefaultCategories(userId, prisma, prefs.businessType)
    }

    return ok({ reset: true, businessType: prefs?.businessType ?? null })
  } catch (err) {
    const locked = periodLockResponse(err)
    if (locked) return locked
    logger.error('setup-reset-categories', 'POST error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to reset categories')
  }
}
