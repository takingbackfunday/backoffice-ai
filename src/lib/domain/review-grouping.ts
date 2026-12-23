import type { ReviewItemState } from '@/generated/prisma/client'
import { getUserBusinessType, type BusinessType } from '@/lib/business-type'
import { assignmentName, isBusiness } from '@/lib/assignments'
import { lockedThrough } from '@/lib/period-locks/guard'
import { money } from '@/lib/money'
import { day, fingerprint, reviewScope, version, withoutAccountNames, type Tx } from './scope'
import { loadRows, linked, type BankRecord } from './records'
import { rentBook, rentCandidates } from './rent-status'
import { DomainError } from './errors'
import type { ItemInput } from './review-schemas'

export function normalizeGroupKey(row: Pick<BankRecord, 'payeeId' | 'description'>) {
  if (row.payeeId) return `payee:${row.payeeId}`
  const text = row.description.toLowerCase().replace(/\b\d{1,2}[/-]\d{1,2}\b/g, ' ')
    .replace(/\b\d{4,}\b/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 60)
  return text ? `desc:${text}` : null
}

/** Business rows need an accounting destination. Null or legacy UNATTRIBUTED
 * lines are undecided even when a category is already set. Personal rows never
 * need a destination. */
export function assignmentUndecided(row: Pick<BankRecord, 'splits' | 'project'>, businessType: BusinessType | null): boolean {
  if (!isBusiness(businessType)) return false
  const lines = row.splits.length ? row.splits : [row]
  return lines.some(line => {
    const role = line.project?.accountingRole
    return !role || role === 'UNATTRIBUTED'
  })
}

function displayRow(row: BankRecord, businessType: BusinessType, through: string | null) {
  const lines = row.splits.length ? row.splits : [row]
  const personalLines = isBusiness(businessType) ? lines.filter(l => l.project?.accountingRole === 'PERSONAL').length : 0
  const legacy = !row.splits.length && !row.categoryId && !!row.category?.trim()
  return { id: row.id, date: day(row.date), account: row.account.name, description: row.description,
    amount: row.amount.toFixed(2), currency: row.account.currency, version: version(row), personalLines,
    assignment: row.splits.length ? `Split (${row.splits.length})` : row.project ? assignmentName(row.project)
      : businessType === 'personal' ? 'No project' : 'Unassigned',
    category: row.splits.length ? 'Split' : row.categoryRef?.name ?? row.category, legacy,
    split: !!row.splits.length, linked: linked(row), locked: !!through && day(row.date) <= through,
    projectId: row.splits.length ? null : row.projectId }
}
type Candidate = ReturnType<typeof rentCandidates>[number]
type DisplayRow = ReturnType<typeof displayRow>
function makeItem(itemType: ItemInput['itemType'], itemKey: string, rows: DisplayRow[], reason: string,
  states: Map<string, ReviewItemState>, candidate?: Candidate) {
  const factsVersion = fingerprint([itemType, withoutAccountNames(rows), reason, withoutAccountNames(candidate)])
  const prior = states.get(itemKey)
  const current = prior?.factsVersion === factsVersion ? prior : undefined
  const disposition = current?.disposition === 'DEFERRED' || current?.disposition === 'DISMISSED' ? current.disposition : 'OPEN'
  return { itemType, itemKey, rows, reason, candidate, factsVersion, disposition, note: current?.note ?? null,
    version: fingerprint([factsVersion, prior?.updatedAt, disposition]), rowCount: rows.length, currency: rows[0].currency,
    totalAmount: rows.reduce((total, r) => total.plus(r.amount), money(0)).toFixed(2) }
}

export function partitionReview(rows: BankRecord[], businessType: BusinessType, through: string | null,
  candidates: Candidate[], saved: ReviewItemState[]) {
  const states = new Map(saved.map(s => [s.itemKey, s]))
  const byCredit = new Map(candidates.map(c => [c.transactionId, c]))
  const personal: DisplayRow[] = [], alreadyCategorized: DisplayRow[] = []
  const groups: ReturnType<typeof makeItem>[] = [], exceptions: typeof groups = [], undecided: typeof groups = []
  const buckets = new Map<string, DisplayRow[]>()
  const undecidedBuckets = new Map<string, { view: DisplayRow; reason: string }[]>()
  for (const row of rows) {
    const view = displayRow(row, businessType, through)
    const credit = byCredit.get(row.id)
    const outlier = (reason: string) => exceptions.push(makeItem('OUTLIER_TX', `tx:${row.id}`, [view], reason, states))
    if (credit) {
      exceptions.push(makeItem('RENT_CREDIT_EXCEPTION', `rent_credit:${row.id}`, [view],
        `${row.importOverlap ? 'Possible repeat. ' : ''}${credit.status === 'NEEDS_ASSIGNMENT' ? 'Which property received this credit?' : 'Compare rent and refundable deposit.'}`, states, credit))
    } else if (row.importOverlap && !view.linked) {
      exceptions.push(makeItem('OVERLAP_AMBIGUOUS', `overlap:${row.id}`, [view], 'Possible repeated bank entry.', states))
    } else if (view.personalLines === (row.splits.length || 1)) personal.push(view)
    else if (row.splits.length) {
      if (row.splits.some(s => !s.categoryId && !(isBusiness(businessType) && s.project?.accountingRole === 'PERSONAL'))) {
        outlier('Check uncategorized split lines in Transactions.')
      } else if (assignmentUndecided(row, businessType)) {
        undecided.push(makeItem('UNDECIDED_ASSIGNMENT', `undecided:${row.id}`, [view],
          'Split lines still have an undecided assignment — edit in Transactions.', states))
      } else alreadyCategorized.push(view)
    } else if (row.categoryId || view.legacy || view.linked) {
      if (assignmentUndecided(row, businessType)) {
        const reason = view.linked ? 'Linked entry — assignment still undecided.'
          : view.legacy && !view.category ? 'Legacy label — assignment still undecided.'
          : 'Category set — assignment still undecided.'
        const key = !view.split && !view.linked && !view.locked ? normalizeGroupKey(row) : null
        if (key) {
          const bucketKey = `undecided_group:${view.currency}:${fingerprint(key)}`
          const list = undecidedBuckets.get(bucketKey) ?? []
          list.push({ view, reason })
          undecidedBuckets.set(bucketKey, list)
        } else {
          undecided.push(makeItem('UNDECIDED_ASSIGNMENT', `undecided:${row.id}`, [view], reason, states))
        }
      } else alreadyCategorized.push(view)
    } else {
      const key = normalizeGroupKey(row)
      if (!key) { outlier('No recognizable merchant.'); continue }
      const bucket = `group:${view.currency}:${fingerprint(key)}`
      const list = buckets.get(bucket) ?? []
      list.push(view)
      buckets.set(bucket, list)
    }
  }
  for (const [key, list] of undecidedBuckets) {
    if (list.length > 1) {
      undecided.push(makeItem('UNDECIDED_ASSIGNMENT', key, list.map(entry => entry.view),
        'Same payee or similar description — assignment still undecided.', states))
    } else {
      undecided.push(makeItem('UNDECIDED_ASSIGNMENT', `undecided:${list[0].view.id}`, [list[0].view], list[0].reason, states))
    }
  }
  for (const [key, list] of buckets) {
    if (list.length > 1) groups.push(makeItem('CATEGORY_GROUP', key, list, 'Same payee or similar description.', states))
    else exceptions.push(makeItem('OUTLIER_TX', `tx:${list[0].id}`, list, 'Choose a category for this entry.', states))
  }
  const byRows = (items: typeof groups) => items.reduce((s, g) => s + g.rowCount, 0)
  const total = personal.length + alreadyCategorized.length + byRows(undecided) + byRows(exceptions) + byRows(groups)
  if (total !== rows.length) throw new DomainError('Could not account for every bank record.')
  return { groups, exceptions, personal, alreadyCategorized, undecided, total }
}

export async function prepareReview(db: Tx, userId: string, reviewId: string) {
  const { scope, review } = await reviewScope(db, userId, reviewId)
  const businessType = await getUserBusinessType(userId, db)
  if (!businessType) throw new DomainError('Choose how you use Backoffice before starting review.')
  const { rows, truncated } = await loadRows(db, userId, scope)
  const through = await lockedThrough(db, userId)
  const candidates = businessType === 'property' ? rentCandidates(rows, await rentBook(db, userId, scope), through) : []
  const saved = await db.reviewItemState.findMany({ where: { reviewId, review: { userId } } })
  const queue = partitionReview(rows, businessType, through, candidates, saved)
  return { scope, review, rows, businessType, queue: { ...queue, truncated,
    warning: truncated ? 'Only the first 10,000 bank records are shown. Narrow the period or accounts.' : null } }
}

export async function buildReviewQueue(db: Tx, userId: string, reviewId: string) {
  return (await prepareReview(db, userId, reviewId)).queue
}
