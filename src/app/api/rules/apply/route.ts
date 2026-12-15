import { auth } from '@clerk/nextjs/server'
import { prisma } from '@/lib/prisma'
import { ok, unauthorized, serverError, periodLockResponse } from '@/lib/api-response'
import { loadUserRules } from '@/lib/rules/user-rules'
import { evaluateRules } from '@/lib/rules/engine'
import type { TransactionFact } from '@/lib/rules/categorization'
import { toDisplay } from '@/lib/money'
import { logger } from '@/lib/log'
import { acquirePeriodLockGate, lockedThrough, splitLockedRows } from '@/lib/period-locks/guard'
import { assignmentSelect, getUserBusinessType } from '@/lib/business-type'
import { canAssignProject } from '@/lib/assignments'

export async function POST() {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    const userRules = await loadUserRules(userId)
    if (userRules.length === 0) return ok({ updated: 0, total: 0 })

    // Rules can only assign projects allowed by the owner's typed business type.
    const businessType = await getUserBusinessType(userId)
    const workspaces = businessType
      ? await prisma.workspace.findMany({ where: { userId }, select: assignmentSelect })
      : []
    const allowedWorkspaceIds = new Set(
      workspaces
        .filter(w => canAssignProject(businessType, w))
        .map(w => w.id),
    )
    const canAssignRuleWorkspace = (id: string) => allowedWorkspaceIds.has(id)

    // Fetch all transactions for this user with their payee and account.
    // Split parents carry their category/project on the lines: category and
    // project patches skip them (a visible skip, not silent misattribution).
    const transactions = await prisma.transaction.findMany({
      where: { account: { userId } },
      include: { account: { select: { name: true, currency: true } }, payee: { select: { name: true } }, splits: { select: { id: true }, take: 1 } },
    })

    // Build list of patches to apply
    const patches: { id: string; date: Date; data: Record<string, unknown> }[] = []
    let splitSkipped = 0

    for (const tx of transactions) {
      const fact: TransactionFact = {
        description: tx.description,
        payeeName: tx.payee?.name ?? null,
        amount: toDisplay(tx.amount),
        currency: tx.account.currency,
        date: tx.date,
        rawDescription: tx.description,
        accountName: tx.account.name,
        notes: tx.notes,
        tags: tx.tags,
      }

      const matches = evaluateRules(fact, userRules, 'first')
      const match = matches[0] ?? null
      if (!match) continue

      const patch: Record<string, unknown> = {}
      if (match.categoryId && match.categoryId !== tx.categoryId) {
        patch.categoryId = match.categoryId
        patch.category = match.categoryName
      } else if (!match.categoryId && match.categoryName && match.categoryName !== tx.category) {
        patch.category = match.categoryName
      }
      if (match.payeeId && match.payeeId !== tx.payeeId) patch.payeeId = match.payeeId
      if (match.workspaceId && match.workspaceId !== tx.workspaceId && canAssignRuleWorkspace(match.workspaceId)) {
        patch.workspaceId = match.workspaceId
      }
      if (match.notes && match.notes !== tx.notes) patch.notes = match.notes
      if (match.addTags?.length) {
        const merged = [...new Set([...tx.tags, ...match.addTags])]
        if (merged.length !== tx.tags.length || merged.some((t) => !tx.tags.includes(t))) {
          patch.tags = merged
        }
      }

      if (Object.keys(patch).length === 0) continue
      if (tx.splits.length > 0) {
        // 409 HAS_SPLITS semantics: rules never rewrite a split parent's
        // category or project; the split editor stays canonical (SDD §3.9).
        const dropped = 'categoryId' in patch || 'category' in patch || 'workspaceId' in patch
        delete patch.categoryId
        delete patch.category
        delete patch.workspaceId
        if (dropped) splitSkipped++
        if (Object.keys(patch).length === 0) continue
      }
      patches.push({ id: tx.id, date: tx.date, data: patch })
    }

    const outcome = patches.length ? await prisma.$transaction(async tx => {
      await acquirePeriodLockGate(tx, userId, false)
      const { unlocked, lockedRows } = splitLockedRows(patches, await lockedThrough(tx, userId), patch => patch.date)
      let updated = 0
      // Recheck the source date: do not apply an old plan to a moved row.
      for (const { id, date, data } of unlocked) {
        const result = await tx.transaction.updateMany({ where: { id, date, account: { userId } }, data })
        updated += result.count
      }
      return { updated, lockedRows }
    }, { timeout: 60_000 }) : { updated: 0, lockedRows: { count: 0, firstDate: null, lastDate: null } }
    return ok({ ...outcome, splitSkipped: { count: splitSkipped }, total: transactions.length })
  } catch (err) {
    const locked = periodLockResponse(err)
    if (locked) return locked
    logger.error('rules-apply', 'POST error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to apply rules')
  }
}
