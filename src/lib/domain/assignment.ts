import type { PrismaClient } from '@/generated/prisma/client'
import { assignmentSelect, getUserBusinessType } from '@/lib/business-type'
import { assignmentName, builtIns, canAssignProject, isBuiltIn, type AssignmentProject } from '@/lib/assignments'
import { closeImpact } from '@/lib/finance/property-changes/service'
import { lockedThrough } from '@/lib/period-locks/guard'
import { assertCashRowUnlinked } from '@/lib/cash-row-exclusivity'
import { DomainError, missing, stale } from './errors'
import { checkScope, day, fingerprint, lockRows, reviewScope, version, type Tx } from './scope'
import { linked, loadRows } from './records'
import { withReceipt, type Receipt } from './receipts'
import type { AssignmentInput } from './review-schemas'

function side(project: AssignmentProject | null, personal: boolean) {
  return { projectId: project?.id ?? null, name: project ? assignmentName(project) : personal ? 'No project' : 'Unassigned',
    role: project?.accountingRole ?? null }
}

export async function previewAssignment(db: Tx, userId: string, transactionId: string, reviewId?: string) {
  const scope = reviewId ? (await reviewScope(db, userId, reviewId)).scope : undefined
  const [row] = (await loadRows(db, userId, undefined, [transactionId])).rows
  if (!row) throw missing()
  checkScope(row, scope)
  const businessType = await getUserBusinessType(userId, db)
  const projects = await db.workspace.findMany({ where: { userId, isActive: true }, select: assignmentSelect, orderBy: { name: 'asc' } })
  const through = await lockedThrough(db, userId)
  const impact = await closeImpact(db, userId, row)
  const allocations = await db.allocationSet.findMany({ where: { transactionId, userId, isActive: true },
    select: { id: true, version: true, closeId: true, updatedAt: true }, orderBy: { id: 'asc' } })
  const protectedClose = await db.taxClose.findFirst({ where: { userId, taxYear: row.date.getUTCFullYear(),
    accountIds: { has: row.accountId }, status: { not: 'DRAFT' } }, select: { id: true } })
  const blocked = !businessType ? 'Choose your business type first.'
    : row.splits.length ? 'Use the split editor for this transaction.'
    : linked(row) ? 'This transaction is linked to a payment, deposit or bill.'
    : through && day(row.date) <= through ? 'The period is locked.'
    : protectedClose ? 'Review the closed period before changing this assignment.'
    : allocations.length ? 'Review the active tax allocation before changing this assignment.' : null
  const current = side(row.workspace, businessType === 'personal')
  const snapshot = { userId, scope, businessType, transactionId, version: version(row), current, impact, allocations,
    through, pending: row.invoicePaymentSuggestions, accountId: row.accountId, currency: row.account.currency,
    description: row.description, account: row.account.name, categoryId: row.categoryId,
    date: day(row.date), amount: row.amount.toFixed(2), category: row.categoryRef?.name ?? row.category }
  const choices = [...projects.filter(p => canAssignProject(businessType, p)), null].map(project => ({
    ...side(project, businessType === 'personal'),
    effect: project && isBuiltIn(project.accountingRole) ? builtIns[project.accountingRole].detail
      : project ? 'Include in this activity.' : businessType === 'personal' ? 'Leave without a project.' : 'Leave undecided.',
    previewVersion: fingerprint({ snapshot, project }),
  }))
  return { transactionId, description: row.description, account: row.account.name, currency: snapshot.currency,
    amount: snapshot.amount, date: snapshot.date, category: snapshot.category, version: snapshot.version,
    current, blocked, businessType, projects, choices, impact, pendingSuggestions: snapshot.pending.length,
    factsVersion: fingerprint(snapshot) }
}

async function apply(tx: Tx, userId: string, transactionId: string, input: Pick<AssignmentInput, 'projectId' | 'reviewId'>,
  expected: string, reversing = false, write = true) {
  if (write) await lockRows(tx, userId, [transactionId])
  const preview = await previewAssignment(tx, userId, transactionId, input.reviewId)
  if (preview.blocked) throw new DomainError(preview.blocked)
  // An attended correction may restore the exact prior undecided destination.
  // It is never offered as a fresh assignment.
  const legacy = reversing && preview.projects.find(p => p.id === input.projectId && p.accountingRole === 'UNATTRIBUTED')
  const target = legacy ? { ...side(legacy, false), previewVersion: fingerprint([preview.factsVersion, legacy]) }
    : preview.choices.find(p => p.projectId === input.projectId)
  if (!target || target.previewVersion !== expected || input.projectId === preview.current.projectId) throw stale()
  await assertCashRowUnlinked(tx, transactionId)
  const saved = write ? await tx.transaction.update({ where: { id: transactionId, account: { userId } }, data: { workspaceId: input.projectId } }) : null
  const reversePreview = reversing ? null : await previewAssignment(tx, userId, transactionId, input.reviewId)
  const prior = reversePreview?.projects.find(p => p.id === preview.current.projectId && p.accountingRole === 'UNATTRIBUTED')
  return {
    summary: `${preview.currency} ${preview.amount} · ${preview.current.name} → ${target.name}`,
    targetIds: [transactionId], reviewId: input.reviewId,
    before: { ...preview.current, version: preview.version, impact: preview.impact, date: preview.date, amount: preview.amount,
      currency: preview.currency, category: preview.category, account: preview.account },
    after: { projectId: target.projectId, name: target.name, role: target.role, version: saved ? version(saved) : null,
      reversalVersion: prior ? fingerprint([reversePreview!.factsVersion, prior])
        : reversePreview?.choices.find(p => p.projectId === preview.current.projectId)?.previewVersion ?? null },
  }
}

export function commitAssignment(db: PrismaClient, userId: string, transactionId: string, input: AssignmentInput) {
  return withReceipt(db, userId, input.idempotencyKey, { transactionId, input }, async tx => ({
    ...await apply(tx, userId, transactionId, input, input.previewVersion), actionType: 'ASSIGNMENT_SET',
  }))
}

export async function reverseAssignment(tx: Tx, userId: string, receipt: Receipt, write: boolean) {
  const { reversalVersion } = receipt.afterState as { reversalVersion: string | null }
  if (!reversalVersion) throw new DomainError('The former destination is no longer available. Choose a new assignment instead.')
  return apply(tx, userId, receipt.targetIds[0], {
    projectId: (receipt.beforeState as { projectId: string | null }).projectId, reviewId: receipt.reviewId ?? undefined,
  }, reversalVersion, true, write)
}
