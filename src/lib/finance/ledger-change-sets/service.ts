import { randomUUID } from 'node:crypto'
import type { LedgerChangeSet, Prisma, PrismaClient } from '@/generated/prisma/client'
import { editableTransactionWhere } from '@/lib/mcp/finance-scope'
import { AttributionPreviewError, loadAttributionBatchEvidence } from '@/lib/attribution/service'
import { groupBy } from '@/lib/group-by'
import { isScheduleUnit, needsAttribution, scheduleUnitWhere } from '@/lib/workspaces/accounting-role'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'
import {
  afterValues, attributionProposalInput, ATTRIBUTION_VERSION, fingerprint, LedgerChangeSetError, LIFETIME_MS, MAX_ROWS,
  normalizeAttributionRequest, normalizeRequest, normalizeRuleRequest, notFound, payloadEntries, payloadFits,
  proposalInput, QUOTA, QUOTA_WINDOW_MS, readPayload, RULE_VERSION, sameValues, sealPayload, stale, VERSION,
  type AttributionGroup, type AttributionProposalInput, type Payload, type ProposalInput, type SnapshotRow, type Targets, type Values,
} from './policy'
import { purgeDeadline } from './retention-policy'
import { withAppUrl } from '@/lib/mcp/app-url'
import { matchesConditions, type ConditionDef } from '@/lib/rules/evaluate-condition'
import { money, toDisplay } from '@/lib/money'
import { lockedThrough } from '@/lib/period-locks/guard'
import type { RuleChangeSetInput } from '@/lib/mcp/finance-rule-preview'

const reviewSelect = {
  id: true, accountId: true, date: true, amount: true, updatedAt: true, description: true,
  categoryId: true, category: true, workspaceId: true,
  account: { select: { userId: true, name: true, currency: true } },
  categoryRef: { select: { userId: true, name: true } },
  workspace: { select: { userId: true, name: true, type: true, accountingRole: true } },
  splits: { select: { id: true }, take: 1 },
} satisfies Prisma.TransactionSelect
type ReviewTransaction = Prisma.TransactionGetPayload<{ select: typeof reviewSelect }>
type Action = 'apply' | 'discard'

const ruleSelect = {
  ...reviewSelect, tags: true,
  payee: { select: { name: true, userId: true } },
  invoicePayment: { select: { id: true } },
  invoicePaymentSuggestions: { select: { id: true }, take: 1 },
  bill: { select: { id: true } },
} satisfies Prisma.TransactionSelect
type RuleTransaction = Prisma.TransactionGetPayload<{ select: typeof ruleSelect }>
const RULE_CANDIDATE_LIMIT = 2_000

// Mirrors resolveLedgerCategory (finance-data) without importing that module
// (and its Prisma singleton) into this injected-db service.
function ledgerCategoryState(userId: string, row: RuleTransaction): 'current' | 'legacy' | 'uncategorized' {
  if (row.categoryId !== null) return row.categoryRef?.userId === userId ? 'current' : 'uncategorized'
  return row.category?.trim() ? 'legacy' : 'uncategorized'
}

function summary(proposal: LedgerChangeSet, now: Date) {
  const { id, state, selectedCount, changedCount, createdAt, expiresAt, resolvedAt } = proposal
  const status = state === 'APPLIED' ? 'applied' : state === 'DISCARDED' ? 'discarded'
    : now >= expiresAt ? 'expired' : 'pending'
  return {
    id, status, selectedCount, changedCount, createdAt: createdAt.toISOString(), expiresAt: expiresAt.toISOString(),
    resolvedAt: resolvedAt?.toISOString() ?? null, reviewPath: `/transactions/change-sets/${id}`,
    appUrl: withAppUrl(`/transactions/change-sets/${id}`),
  } as const
}
export type ChangeSetSummary = ReturnType<typeof summary>
const RETIRE_BATCH_SIZE = 100
const retiredRequest = () => new LedgerChangeSetError(410, 'This request ID was retired. Its receipt is no longer available and no proposal was created.')

function prismaCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined
}

function isWriteConflict(error: unknown) {
  if (prismaCode(error) === 'P2034') return true
  // Prisma 7.6's JS adapters can surface COMMIT failures before mapping them
  // to P2034. Accept only the driver-adapter envelope for the same PG conflicts.
  if (!(error instanceof Error) || error.name !== 'DriverAdapterError') return false
  const cause = error.cause
  return Boolean(cause && typeof cause === 'object' && 'originalCode' in cause
    && (cause.originalCode === '40001' || cause.originalCode === '40P01'))
}

async function resolveTargets(db: Prisma.TransactionClient, userId: string, changes: ProposalInput['changes']): Promise<Targets> {
  const { categoryId, projectId } = changes
  const category = typeof categoryId === 'string' ? await db.category.findFirst({ where: { id: categoryId, userId }, select: { id: true, name: true } }) : categoryId
  const project = typeof projectId === 'string' ? await db.workspace.findFirst({ where: { id: projectId, userId, isActive: true }, select: { id: true, name: true } }) : projectId
  if ((categoryId && !category) || (projectId && !project)) throw notFound()
  return { ...(category !== undefined && { category }), ...(project !== undefined && { project }) }
}

async function resolveRows(db: Prisma.TransactionClient, userId: string, ids: string[]) {
  const rows = await db.transaction.findMany({
    where: { id: { in: ids }, AND: [editableTransactionWhere(userId)] }, select: reviewSelect,
  })
  if (rows.length !== ids.length) throw notFound()
  const byId = new Map(rows.map(row => [row.id, row]))
  return ids.map(id => {
    const row = byId.get(id)
    if (!row || row.account.userId !== userId || (row.categoryId !== null && row.categoryRef?.userId !== userId)
      || (row.workspaceId !== null && row.workspace?.userId !== userId)) throw notFound()
    // Split rows carry their category and project on the lines; a change set
    // must not write the cleared parent (SDD §3.9, 409 HAS_SPLITS).
    if (row.splits.length > 0) {
      throw new LedgerChangeSetError(409, 'This transaction has splits; edit its category or project through the split editor instead.')
    }
    return row
  })
}

function snapshot(row: ReviewTransaction, targets: Targets, attribution = false): SnapshotRow {
  const before: Values = {
    categoryId: row.categoryId, legacyCategory: row.category, workspaceId: row.workspaceId,
    categoryName: row.categoryRef?.name ?? null, projectName: row.workspace?.name ?? null,
  }
  const base = {
    id: row.id, accountId: row.accountId, accountName: row.account.name, currency: row.account.currency,
    date: row.date.toISOString(), amount: row.amount.toFixed(2), before,
  }
  const source = attribution ? row.workspace ? [row.workspace.type, row.workspace.accountingRole] as const : null : undefined
  return { ...base, after: afterValues(before, targets), fingerprint: fingerprint(base, row.updatedAt, row.description, source) }
}

function rowCas(row: ReviewTransaction): Prisma.TransactionWhereInput {
  return { id: row.id, accountId: row.accountId, updatedAt: row.updatedAt, date: row.date, amount: row.amount,
    description: row.description, categoryId: row.categoryId, category: row.category, workspaceId: row.workspaceId }
}

async function verifiedRows(db: Prisma.TransactionClient, userId: string, payload: Payload) {
  try {
    const targets = payload.version === VERSION ? await resolveTargets(db, userId, {
      categoryId: payload.targets.category === null ? null : payload.targets.category?.id,
      projectId: payload.targets.project === null ? null : payload.targets.project?.id,
    }) : payload.version === RULE_VERSION ? await resolveTargets(db, userId, {
      categoryId: payload.targets.category.id,
    }) : null
    if (payload.version === ATTRIBUTION_VERSION) {
      const projects = await db.workspace.findMany({
        where: { userId, isActive: true, ...scheduleUnitWhere, id: { in: payload.groups.map(group => group.project.id) } },
        select: { id: true, name: true },
      })
      const names = new Map(projects.map(project => [project.id, project.name]))
      if (payload.groups.some(({ project }) => names.get(project.id) !== project.name)) throw stale()
    }
    const entries = payloadEntries(payload)
    const rows = await resolveRows(db, userId, entries.map(({ row }) => row.id))
    return rows.map((current, index) => {
      const { row: reviewed, targets: reviewedTargets } = entries[index]
      const fresh = snapshot(current, targets ?? reviewedTargets, payload.version === ATTRIBUTION_VERSION)
      if (reviewed.fingerprint !== fresh.fingerprint || !sameValues(reviewed.after, fresh.after)) throw stale()
      return { current, reviewed, targets: reviewedTargets }
    })
  } catch (error) {
    if (error instanceof LedgerChangeSetError && error.status === 404) throw stale()
    throw error
  }
}

type Database = Pick<PrismaClient, 'ledgerChangeSet'> & {
  $transaction<T>(run: (tx: Prisma.TransactionClient) => Promise<T>, options: { isolationLevel: 'Serializable'; timeout: number }): Promise<T>
}

export function ledgerChangeSets(db: Database, clock: () => Date = () => new Date()) {
  async function serializable<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await db.$transaction(run, { isolationLevel: 'Serializable', timeout: 15_000 })
      } catch (error) {
        if (!isWriteConflict(error)) throw error
        if (attempt === 2) throw new LedgerChangeSetError(503, 'The ledger is busy. Check the proposal status and try again.')
      }
    }
  }

  async function propose(userId: string, input: ProposalInput) {
    const parsed = proposalInput.safeParse(input)
    if (!parsed.success) throw new LedgerChangeSetError(400, 'Provide a valid request ID, distinct transaction IDs, and at least one change.')
    const normalized = normalizeRequest(parsed.data)
    return storeProposal(userId, normalized, async tx => {
      const { sortedIds, changes } = normalized
      const targets = await resolveTargets(tx, userId, changes)
      const selected = await resolveRows(tx, userId, sortedIds)
      const rows = selected.map(row => snapshot(row, targets)).filter(row => !sameValues(row.before, row.after))
      if (!rows.length) throw new LedgerChangeSetError(400, 'None of the selected transactions would change.')
      return { version: VERSION, selectedCount: selected.length, targets, rows }
    })
  }

  async function proposeAttribution(userId: string, input: AttributionProposalInput) {
    if (!closeVelocityEnabled()) throw notFound()
    const parsed = attributionProposalInput.safeParse(input)
    if (!parsed.success) throw new LedgerChangeSetError(400, 'Provide a valid request ID, year and 1–200 distinct suggested assignments.')
    const normalized = normalizeAttributionRequest(parsed.data)
    return storeProposal(userId, normalized, async tx => {
      const { sorted, year } = normalized
      const batch = await loadAttributionBatchEvidence(tx, userId, year).catch(error => {
        if (error instanceof AttributionPreviewError) throw new LedgerChangeSetError(400, error.message)
        throw error
      })
      const { targets, suggestions, exceptions } = batch
      const byId = new Map(suggestions.map(item => [item.transactionId, item]))
      const projectById = new Map(targets.map(project => [project.id, project]))
      const linked = new Set(exceptions.filter(item => item.reason === 'LINKED_RECORD').map(item => item.transactionId))
      if (sorted.some(item => linked.has(item.transactionId))) {
        throw new LedgerChangeSetError(409, 'A selected transaction is linked to billing. Refresh the preview and resolve linked exceptions in the app.')
      }
      const rows = await resolveRows(tx, userId, sorted.map(item => item.transactionId))
      const groups = new Map<string, AttributionGroup>()
      for (const [index, current] of rows.entries()) {
        const { targetWorkspaceId } = sorted[index]
        const suggestion = byId.get(current.id)
        const target = projectById.get(targetWorkspaceId)
        if (!target) throw notFound()
        if (suggestion?.targetWorkspaceId !== target.id || current.workspaceId === target.id ||
          !(needsAttribution(current.workspace) || isScheduleUnit(current.workspace))) throw stale()
        const group: AttributionGroup = groups.get(target.id) ?? { project: { id: target.id, name: target.name }, rows: [] }
        group.rows.push({ ...snapshot(current, { project: group.project }, true), confidence: suggestion.confidence, evidence: suggestion.evidence })
        groups.set(target.id, group)
      }
      return { version: ATTRIBUTION_VERSION, selectedCount: rows.length,
        groups: [...groups.values()].sort((a, b) => a.project.id < b.project.id ? -1 : 1) }
    })
  }

  async function proposeRuleCategorization(userId: string, input: RuleChangeSetInput) {
    const { conditions, targetCategoryId, requestId: _requestId, ...scope } = input
    void _requestId
    const normalized = normalizeRuleRequest(input)
    let extras: {
      truncated: boolean; remainingCount: number; eligibleCount: number
      exceptions: { splitCount: number; lockedCount: number; alreadyInTargetCount: number; ineligibleCount: number }
    } | undefined
    const stored = await storeProposal(userId, normalized, async tx => {
      const badRequest = (message: string) => new LedgerChangeSetError(400, message)
      const days = (Date.parse(scope.dateTo) - Date.parse(scope.dateFrom)) / 86_400_000 + 1
      if (!Number.isFinite(days) || days < 1 || days > 366) throw badRequest('Date range must be at most 366 calendar days inclusive.')
      if (new Set(scope.accountIds).size !== scope.accountIds.length) throw badRequest('accountIds must contain distinct IDs.')
      if (!scope.currency && conditions.defs.some(def => def.field === 'amount')) {
        throw badRequest('Specify currency when matching an amount condition.')
      }
      if (scope.amountMin !== undefined && scope.amountMax !== undefined && money(scope.amountMin).gt(scope.amountMax)) {
        throw badRequest('amountMin must be less than or equal to amountMax.')
      }
      const accounts = await tx.account.findMany({ where: { userId, id: { in: scope.accountIds } }, select: { id: true } })
      if (accounts.length !== scope.accountIds.length) throw notFound()
      if (typeof scope.projectId === 'string' && !await tx.workspace.findFirst({
        where: { id: scope.projectId, userId }, select: { id: true },
      })) throw notFound()
      const targets = await resolveTargets(tx, userId, { categoryId: targetCategoryId })
      const category = targets.category
      if (!category || typeof category !== 'object') throw notFound()

      const through = await lockedThrough(tx, userId)
      const rows = await tx.transaction.findMany({
        where: {
          account: scope.currency ? { userId, currency: scope.currency } : { userId },
          accountId: { in: scope.accountIds },
          date: { gte: new Date(`${scope.dateFrom}T00:00:00Z`), lt: new Date(Date.parse(scope.dateTo) + 86_400_000) },
          ...(scope.projectId !== undefined && { workspaceId: scope.projectId }),
          ...(scope.projectId ? { workspace: { userId } } : {}),
          ...(scope.amountMin !== undefined || scope.amountMax !== undefined
            ? { amount: { gte: scope.amountMin, lte: scope.amountMax } } : {}),
        },
        select: ruleSelect, orderBy: [{ date: 'desc' }, { id: 'asc' }], take: RULE_CANDIDATE_LIMIT + 1,
      })
      if (rows.length > RULE_CANDIDATE_LIMIT) {
        throw badRequest(`Rule scope exceeds ${RULE_CANDIDATE_LIMIT} candidate transactions. Choose fewer accounts or a shorter period.`)
      }
      const defs: ConditionDef[] = conditions.defs.map(def => ({
        ...def, value: def.field === 'amount' ? toDisplay(def.value) : def.value,
      }))
      const group = conditions.op === 'and' ? { all: defs } : { any: defs }
      const exceptions = { splitCount: 0, lockedCount: 0, alreadyInTargetCount: 0, ineligibleCount: 0 }
      const eligible: RuleTransaction[] = []
      for (const row of rows) {
        if (scope.categoryState && scope.categoryState !== ledgerCategoryState(userId, row)) continue
        if (!matchesConditions(group, {
          description: row.description, tags: row.tags, amount: toDisplay(row.amount),
          currency: row.account.currency, accountName: row.account.name,
          payeeName: row.payee?.userId === userId ? row.payee.name : null,
        })) continue
        if (row.splits.length > 0) { exceptions.splitCount++; continue }
        if (through && row.date.toISOString().slice(0, 10) <= through) { exceptions.lockedCount++; continue }
        if (row.invoicePayment || row.bill || row.invoicePaymentSuggestions.length > 0
          || (row.categoryId !== null && row.categoryRef?.userId !== userId)
          || (row.workspaceId !== null && row.workspace?.userId !== userId)) { exceptions.ineligibleCount++; continue }
        if (row.categoryId === targetCategoryId && row.categoryRef?.userId === userId) {
          exceptions.alreadyInTargetCount++
          continue
        }
        eligible.push(row)
      }
      if (!eligible.length) throw badRequest('No matching transactions would change.')
      const snapshotRows = eligible.slice(0, MAX_ROWS).map(row => snapshot(row, { category }))
        .filter(row => !sameValues(row.before, row.after))
        .sort((a, b) => a.id < b.id ? -1 : 1)
      if (!snapshotRows.length) throw badRequest('No matching transactions would change.')
      extras = {
        truncated: eligible.length > MAX_ROWS,
        remainingCount: Math.max(0, eligible.length - MAX_ROWS),
        eligibleCount: eligible.length,
        exceptions,
      }
      return { version: RULE_VERSION, selectedCount: snapshotRows.length, targets: { category }, rows: snapshotRows }
    })
    // On an idempotent replay the build does not run, so extras stay absent.
    return { ...stored, ...(extras ? extras : {}) }
  }

  async function storeProposal(userId: string, { requestId, requestHash }: { requestId: string; requestHash: string },
    build: (tx: Prisma.TransactionClient) => Promise<Payload>) {
    const where = { userId_requestId: { userId, requestId } }
    const replay = (record: LedgerChangeSet) => {
      const now = clock()
      if (record.purgeAt <= now) throw retiredRequest()
      if (record.requestHash !== requestHash) throw new LedgerChangeSetError(409, 'This request ID was already used for a different proposal.')
      readPayload(record)
      return summary(record, now)
    }
    async function existingRequest(tx: Prisma.TransactionClient) {
      const existing = await tx.ledgerChangeSet.findUnique({ where })
      if (existing) return replay(existing)
      if (await tx.retiredLedgerChangeSetRequest.findUnique({ where, select: { requestId: true } })) throw retiredRequest()
      return null
    }

    try {
      return await serializable(async tx => {
        const existing = await existingRequest(tx)
        if (existing) return existing
        const count = await tx.ledgerChangeSet.count({ where: { userId, createdAt: { gt: new Date(clock().getTime() - QUOTA_WINDOW_MS) } } })
        if (count >= QUOTA) throw new LedgerChangeSetError(409, 'Too many proposals in the last 24 hours. Try again later.')

        const payload = await build(tx)
        if (!payloadFits(payload)) throw new LedgerChangeSetError(400, 'The review is too large. Choose fewer transactions.')
        const id = randomUUID()
        const createdAt = clock()
        const expiresAt = new Date(createdAt.getTime() + LIFETIME_MS)
        const data = { id, userId, requestId, requestHash, payloadVersion: payload.version, reviewVersion: sealPayload(id, payload),
          payload, selectedCount: payload.selectedCount, changedCount: payloadEntries(payload).length, createdAt, expiresAt,
          purgeAt: purgeDeadline('PENDING', expiresAt) }
        readPayload(data)
        return summary(await tx.ledgerChangeSet.create({ data }), createdAt)
      })
    } catch (error) {
      if (prismaCode(error) === 'P2002') {
        const winner = await serializable(existingRequest)
        if (winner) return winner
      }
      throw error
    }
  }

  async function owned(db: Pick<Prisma.TransactionClient, 'ledgerChangeSet'>, userId: string, id: string, now: Date) {
    const record = await db.ledgerChangeSet.findUnique({ where: { id, userId, purgeAt: { gt: now } } })
    if (!record) throw notFound()
    return record
  }

  async function status(userId: string, id: string) {
    const now = clock()
    const record = await owned(db, userId, id, now)
    readPayload(record)
    return summary(record, now)
  }

  async function review(userId: string, id: string) {
    return serializable(async tx => {
      const now = clock()
      const record = await owned(tx, userId, id, now)
      const payload = readPayload(record)
      const result = summary(record, now)
      let isStale = false
      if (result.status === 'pending') {
        try {
          await verifiedRows(tx, userId, payload)
        } catch (error) {
          if (!(error instanceof LedgerChangeSetError) || error.status !== 409) throw error
          isStale = true
        }
      }
      return { summary: result, reviewVersion: record.reviewVersion, rows: payloadEntries(payload).map(({ row }) => row), isStale,
        ...(payload.version === ATTRIBUTION_VERSION ? { groups: payload.groups } : {}) }
    })
  }

  async function resolve(userId: string, id: string, reviewVersion: string, action: Action) {
    return serializable(async tx => {
      const now = clock()
      const record = await owned(tx, userId, id, now)
      if (record.reviewVersion !== reviewVersion) throw new LedgerChangeSetError(409, 'The review version does not match. Reload the review.')
      const payload = readPayload(record)
      const state = action === 'apply' ? 'APPLIED' : 'DISCARDED'
      if (record.state === state) return summary(record, now)
      if (record.state !== 'PENDING') throw new LedgerChangeSetError(409, 'This proposal has already been resolved.')
      if (action === 'apply' && payload.version === ATTRIBUTION_VERSION && !closeVelocityEnabled()) throw notFound()
      const expired = () => new LedgerChangeSetError(410, 'This proposal expired. Nothing was applied.')
      if (now >= record.expiresAt) throw expired()
      const rows = action === 'apply' ? await verifiedRows(tx, userId, payload) : []

      const resolvedAt = clock()
      if (resolvedAt >= record.expiresAt) throw expired()
      const result = { state, resolvedAt, resolvedByUserId: userId, purgeAt: purgeDeadline(state, resolvedAt) } as const
      const claim = await tx.ledgerChangeSet.updateMany({
        where: { id, userId, state: 'PENDING', reviewVersion, expiresAt: { gt: resolvedAt } }, data: result,
      })
      if (claim.count !== 1) throw new LedgerChangeSetError(409, 'The proposal changed. Reload the review.')

      if (payload.version === ATTRIBUTION_VERSION) {
        // One statement per destination keeps the 200-row limit practical over
        // a remote connection. Distinct IDs make the count a CAS for the whole group.
        const byProject = groupBy(rows, ({ reviewed }) => reviewed.after.workspaceId!)
        for (const workspaceId of [...byProject.keys()].sort()) {
          const group = byProject.get(workspaceId)!
          const write = await tx.transaction.updateMany({
            where: { AND: [editableTransactionWhere(userId), { OR: group.map(({ current }) => rowCas(current)) }] },
            data: { workspaceId },
          })
          if (write.count !== group.length) throw stale()
        }
      } else {
        for (const { current: row, reviewed: { after }, targets } of rows) {
          const write = await tx.transaction.updateMany({
            where: { ...rowCas(row), AND: [editableTransactionWhere(userId)] },
            data: {
              ...(targets.category !== undefined && { categoryId: after.categoryId, category: after.legacyCategory }),
              ...(targets.project !== undefined && { workspaceId: after.workspaceId }),
            },
          })
          if (write.count !== 1) throw stale()
        }
      }
      return summary({ ...record, ...result }, resolvedAt)
    })
  }

  // Operator-only maintenance. A committed purge never loses retry protection;
  // a failed or concurrent attempt cannot leave a half-moved snapshot.
  async function retireDue() {
    const cutoff = clock()
    return serializable(async tx => {
      const due = await tx.ledgerChangeSet.findMany({
        where: { purgeAt: { lte: cutoff } }, orderBy: [{ purgeAt: 'asc' }, { id: 'asc' }],
        select: { id: true, userId: true, requestId: true }, take: RETIRE_BATCH_SIZE,
      })
      if (!due.length) return { retired: 0, mayHaveMore: false }
      const removed = await tx.ledgerChangeSet.deleteMany({ where: { id: { in: due.map(row => row.id) }, purgeAt: { lte: cutoff } } })
      if (removed.count !== due.length) throw new Error('Could not retire the complete batch.')
      await tx.retiredLedgerChangeSetRequest.createMany({ data: due.map(({ userId, requestId }) => ({ userId, requestId })) })
      return { retired: removed.count, mayHaveMore: due.length === RETIRE_BATCH_SIZE }
    })
  }

  // Caller must verify the owner, revoke access and drain in-flight C2 requests
  // before erasure. Otherwise a newly authenticated writer could recreate data.
  async function eraseOwner(userId: string) {
    if (!userId || userId.trim() !== userId) throw new Error('Expected an exact owner ID.')
    return serializable(async tx => {
      const where = { userId }
      const snapshots = await tx.ledgerChangeSet.deleteMany({ where })
      const markers = await tx.retiredLedgerChangeSetRequest.deleteMany({ where })
      if (await tx.ledgerChangeSet.count({ where }) || await tx.retiredLedgerChangeSetRequest.count({ where })) {
        throw new Error('Could not verify change-set erasure.')
      }
      return { snapshots: snapshots.count, markers: markers.count }
    })
  }

  return { propose, proposeAttribution, proposeRuleCategorization, status, review, resolve, retireDue, eraseOwner }
}
