/**
 * Interim financial statements — shared service (SDD §8, §9).
 *
 * The app routes, exports and MCP tools all call this module so they share one
 * loader, one pure engine and one snapshot format. Persistence is owner-scoped
 * by `userId` everywhere; a foreign or missing ID is a 404 and never leaks.
 *
 * Freeze writes a draft snapshot; issue is app-only and binds to a preview
 * hash under Serializable isolation, mirroring `approveFinalTaxClose`.
 */

import type { PrismaClient, Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { ownedProjectIdSet } from '@/lib/owned-projects'
import { hashCanonical } from '@/lib/tax-close/snapshot'
import { personalWorkspaceWhere } from '@/lib/workspaces/accounting-role'
import { closeVelocityEnabled } from '@/lib/workspaces/close-velocity-config'
import { loadScopedTaxWarnings } from '@/lib/tax-warnings/service'
import { fingerprintInputs } from '@/lib/period-locks/drift'
import { acquirePeriodLockGate } from '@/lib/period-locks/guard'
import { changePeriodLock } from '@/lib/period-locks/service'
import { isSerializationConflict } from '@/lib/db-conflicts'
import { lockOwnedAccounts } from '@/lib/accounts'
import { DomainError } from '@/lib/domain/errors'
import { withAppUrl } from '@/lib/mcp/app-url'
import { readVarianceNotes, type VarianceNote, varianceNotesInput } from './variance-notes'
import type { z } from 'zod/v4'
import { isMonthEnd } from './balances'
import { FinancialStatementsError } from './errors'
import { loadStatementInputs, parseWaivers, type LoadedStatements } from './load'
import { buildStatementsPreview } from './preview'
import { suggestImprovements, suggestStatementRoles, RoleSuggestion, ImprovementSuggestion } from './role-suggestions'
import {
  COMPARATIVE_IDS, ComparativeId, MovementMatchInput, StatementsPreview, WaiverInput, centsFromDecimal, AllocationPortionInput,
} from './types'

export { FinancialStatementsError }

export const STATEMENTS_EXPORT_PATH = '/api/finance/statements-export'
export const STATEMENTS_SNAPSHOT_VERSION = '2026.2'

const iso = (date: Date): string => date.toISOString().slice(0, 10)
const utc = (date: string): Date => new Date(`${date}T00:00:00Z`)
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

type Db = PrismaClient

/** Scope and snapshot writes lock the set's accounts (ownership only, archived
 *  included) so account deletion cannot interleave and leave dangling IDs. */
async function lockSetAccounts(txn: Prisma.TransactionClient, userId: string, ids: string[]) {
  try {
    await lockOwnedAccounts(txn, userId, ids)
  } catch (error) {
    if (error instanceof DomainError && error.status === 404) throw new FinancialStatementsError('Record not found.', 404)
    throw error
  }
}

export type StatementSetSummary = {
  id: string
  entityName: string
  basis: string
  fiscalYear: number
  asOfDate: string
  currency: string
  accountIds: string[]
  personalWorkspaceIds: string[]
  comparatives: ComparativeId[]
  includeDepreciation: boolean
  waivers: WaiverInput[]
  status: 'DRAFT' | 'ISSUED'
  latestRevision: number | null
  createdAt: string
  updatedAt: string
}

export type StatementSetInput = {
  entityName: string
  basis?: string
  fiscalYear: number
  asOfDate: string
  accountIds: string[]
  personalWorkspaceIds?: string[]
  comparatives?: string[]
  includeDepreciation?: boolean
}

export type SnapshotSummary = {
  id: string
  setId: string
  revision: number
  contentHash: string
  isDraft: boolean
  attestation: Record<string, unknown> | null
  createdAt: string
}

export type FrozenStatements = SnapshotSummary & { downloadPath: string; appUrl?: string }

export type IssueAttestation = { name: string; title: string }

export type AnchorInput = {
  accountId: string
  date: string
  balanceCents: number
  source: 'STATEMENT' | 'ONLINE_BALANCE' | 'OWNER_DECLARED'
  evidence?: string | null
}

export type DebtInputDto = {
  creditor: string
  kind: 'MORTGAGE' | 'HELOC' | 'TERM_LOAN' | 'LINE_OF_CREDIT' | 'VEHICLE' | 'EQUIPMENT' | 'OWNER_LOAN' | 'OTHER'
  workspaceId?: string | null
  currency?: string
  originalAmountCents?: number | null
  originationDate?: string | null
  interestRatePct?: number | null
  monthlyPaymentCents?: number | null
  maturityDate?: string | null
  collateral?: string | null
  status?: 'CURRENT' | 'PAST_DUE' | 'PAID_OFF'
  toBeRefinanced?: boolean
}

export type BalanceItemDto = {
  workspaceId?: string | null
  kind: 'FIXED_ASSET_COST' | 'IMPROVEMENTS' | 'ACCUMULATED_DEPRECIATION' | 'OTHER_ASSET' | 'OTHER_LIABILITY'
  label: string
  date: string
  amountCents: number
  evidence?: string | null
}

export type AnchorDto = Awaited<ReturnType<ReturnType<typeof createFinancialStatementsService>['listAnchors']>>[number]
export type DebtDto = Awaited<ReturnType<ReturnType<typeof createFinancialStatementsService>['listDebts']>>[number]
export type ItemDto = Awaited<ReturnType<ReturnType<typeof createFinancialStatementsService>['listItems']>>[number]

export type PreviewResult = {
  set: StatementSetSummary
  preview: StatementsPreview
  roleSuggestions: RoleSuggestion[]
  improvementSuggestions: ImprovementSuggestion[]
  notes: string[]
  taxWarnings?: Awaited<ReturnType<typeof loadScopedTaxWarnings>>
  varianceNotes?: VarianceNote[]
  /** Editable records, refreshed with the preview so the rail never goes stale. */
  anchors: AnchorDto[]
  debts: DebtDto[]
  items: ItemDto[]
}

const EVIDENCE_MAX = 500
const LONG_DIGITS = /\d{9,}/

function assertEvidence(text: string | null | undefined): string | null {
  if (text === null || text === undefined) return null
  const trimmed = text.trim()
  if (!trimmed) return null
  if (trimmed.length > EVIDENCE_MAX) throw new FinancialStatementsError(`Evidence notes are capped at ${EVIDENCE_MAX} characters.`, 400)
  if (LONG_DIGITS.test(trimmed)) throw new FinancialStatementsError('Evidence notes must not contain account numbers.', 400)
  return trimmed
}

function assertCents(value: number, label: string, { allowNegative = true, allowZero = true } = {}): number {
  if (!Number.isSafeInteger(value)) throw new FinancialStatementsError(`${label} must be integer cents.`, 400)
  if (!allowNegative && value < 0) throw new FinancialStatementsError(`${label} cannot be negative.`, 400)
  if (!allowZero && value === 0) throw new FinancialStatementsError(`${label} is required.`, 400)
  return value
}

function assertDate(value: string, label: string): string {
  if (!DATE_RE.test(value)) throw new FinancialStatementsError(`${label} must be a YYYY-MM-DD date.`, 400)
  return value
}

const DECIMAL_2 = (cents: number) => (cents / 100).toFixed(2)

function snapshotSummary(row: {
  id: string; setId: string; revision: number; contentHash: string; isDraft: boolean;
  attestation: Prisma.JsonValue | null; createdAt: Date;
}): SnapshotSummary {
  return {
    id: row.id, setId: row.setId, revision: row.revision, contentHash: row.contentHash, isDraft: row.isDraft,
    attestation: row.attestation && typeof row.attestation === 'object' && !Array.isArray(row.attestation)
      ? row.attestation as Record<string, unknown> : null,
    createdAt: row.createdAt.toISOString(),
  }
}

/**
 * Signed movement legs for hashing, sorted by lineId: identity, kind and both
 * signed cent fields. Editing `matchedAmount` (or swapping the match) must
 * change every fingerprint/digest that embeds movements — lineId+kind alone
 * would silently reuse a stale preview hash across a partial-match edit.
 */
export function movementFingerprintRows(movements: ReadonlyMap<string, MovementMatchInput> | undefined) {
  return [...(movements ?? [])]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([lineId, match]) => [lineId, match.matchId, match.kind, match.matchedCents, match.remainderCents])
}

export function statementInputFingerprints(loaded: LoadedStatements) {
  const { engine, categories } = loaded
  const set = engine.scope
  return fingerprintInputs({
    scope: [set.entityName, set.basis, set.fiscalYear, set.asOfDate, set.currency, set.accountIds, set.personalWorkspaceIds, set.includeDepreciation, set.comparatives],
    ledger: [...engine.rows, ...(engine.comparativeRows ?? [])].map(row => [row.transactionId, row.accountId, row.date, row.amountCents, row.category?.id, row.workspaceId, row.description, row.legacyLabel]),
    balanceActivity: engine.balanceRows,
    anchors: engine.anchors, debts: engine.debts, balanceItems: engine.balanceItems,
    ...(engine.fixedAssets?.length ? { fixedAssets: engine.fixedAssets } : {}),
    ...(engine.escrowEntries?.length ? { escrowEntries: engine.escrowEntries } : {}),
    ...(engine.escrowAnchors?.length ? { escrowAnchors: engine.escrowAnchors } : {}),
    taxonomy: [engine.groups, categories], properties: engine.properties, deposits: [engine.leases, engine.depositEvents?.filter(event => event.date <= set.asOfDate) ?? []],
    allocations: [...(engine.allocationsByLineId ?? [])], movements: movementFingerprintRows(engine.movementMatchesByLineId),
  })
}

export async function liveStatementInputFingerprints(tx: Prisma.TransactionClient, userId: string, setId: string) {
  const set = await tx.financialStatementSet.findFirst({ where: { id: setId, userId } })
  if (!set) throw new FinancialStatementsError('Record not found.', 404)
  return statementInputFingerprints(await loadStatementInputs(tx, userId, set))
}

export function createFinancialStatementsService(db: Db) {
  async function requireSet(userId: string, setId: string) {
    const set = await db.financialStatementSet.findFirst({
      where: { id: setId, userId },
      include: { snapshots: { select: { revision: true }, orderBy: { revision: 'desc' }, take: 1 } },
    })
    if (!set) throw new FinancialStatementsError('Record not found.', 404)
    return set
  }

  /**
   * Raw summary: the stored scope verbatim. Snapshot payload building
   * (freeze/issue) calls this with no owned-project argument so stored
   * hashes stay stable, and no internal path consumes a filtered summary
   * as input. Live read paths pass `ownedPersonalProjectIds` to drop
   * personal-project IDs that no longer resolve as owned by the caller
   * (corrupt or transferred links); `accountIds` always pass through raw.
   * The stored row is never rewritten by a read.
   */
  function summarizeSet(row: {
    id: string; entityName: string; basis: string; fiscalYear: number; asOfDate: Date; currency: string;
    accountIds: string[]; personalProjectIds: string[]; comparatives: string[]; includeDepreciation: boolean;
    waivers: Prisma.JsonValue; status: 'DRAFT' | 'ISSUED'; createdAt: Date; updatedAt: Date;
    snapshots?: { revision: number }[];
  }, ownedPersonalProjectIds?: ReadonlySet<string>): StatementSetSummary {
    return {
      id: row.id, entityName: row.entityName, basis: row.basis, fiscalYear: row.fiscalYear,
      asOfDate: iso(row.asOfDate), currency: row.currency, accountIds: row.accountIds,
      personalWorkspaceIds: ownedPersonalProjectIds
        ? row.personalProjectIds.filter(id => ownedPersonalProjectIds.has(id))
        : row.personalProjectIds,
      comparatives: row.comparatives.filter((value): value is ComparativeId => (COMPARATIVE_IDS as string[]).includes(value)),
      includeDepreciation: row.includeDepreciation, waivers: parseWaivers(row.waivers), status: row.status,
      latestRevision: row.snapshots?.[0]?.revision ?? null,
      createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
    }
  }

  /** Owned subset of the personal-project IDs stored on the given sets, for live summaries only. */
  async function ownedPersonalProjectIdSet(userId: string, rows: readonly { personalProjectIds: string[] }[]) {
    return ownedProjectIdSet(db, userId, rows.flatMap(row => row.personalProjectIds))
  }

  const liveProjectId = (projectId: string | null, ownedProjectIds: ReadonlySet<string>) =>
    projectId !== null && ownedProjectIds.has(projectId) ? projectId : null

  async function validateSetInput(userId: string, input: StatementSetInput, client: Prisma.TransactionClient = db) {
    const entityName = input.entityName?.trim()
    if (!entityName || entityName.length > 200) throw new FinancialStatementsError('The entity name as it appears on the loan application is required.', 400)
    const basis = (input.basis ?? 'CASH').toUpperCase()
    if (basis !== 'CASH') throw new FinancialStatementsError('Only the cash basis is supported in v1.', 400)
    if (!Number.isInteger(input.fiscalYear) || input.fiscalYear < 2000 || input.fiscalYear > 2100) {
      throw new FinancialStatementsError('fiscalYear must be a four-digit year.', 400)
    }
    assertDate(input.asOfDate, 'asOfDate')
    if (!isMonthEnd(input.asOfDate) || Number(input.asOfDate.slice(0, 4)) !== input.fiscalYear) {
      throw new FinancialStatementsError('The as-of date must be a month-end inside the fiscal year.', 400)
    }
    const accountIds = [...new Set(input.accountIds ?? [])]
    if (accountIds.length === 0) throw new FinancialStatementsError('At least one in-scope account is required.', 400)
    const accounts = await client.account.findMany({ where: { userId, id: { in: accountIds } }, select: { id: true, currency: true } })
    if (accounts.length !== accountIds.length) throw new FinancialStatementsError('Record not found.', 404)
    const currencies = [...new Set(accounts.map(account => account.currency))]
    if (currencies.length !== 1) throw new FinancialStatementsError('All in-scope accounts must share one currency.', 400, 'MULTI_CURRENCY')
    const personalWorkspaceIds = input.personalWorkspaceIds === undefined
      ? (await client.project.findMany({ where: { userId, ...personalWorkspaceWhere }, select: { id: true }, orderBy: { id: 'asc' } })).map(row => row.id)
      : [...new Set(input.personalWorkspaceIds)]
    if (input.personalWorkspaceIds !== undefined && personalWorkspaceIds.length > 0) {
      const projects = await client.project.findMany({ where: { userId, id: { in: personalWorkspaceIds } }, select: { id: true } })
      if (projects.length !== personalWorkspaceIds.length) throw new FinancialStatementsError('Record not found.', 404)
    }
    const comparatives = [...new Set(input.comparatives ?? [])]
    if (comparatives.some(value => !(COMPARATIVE_IDS as string[]).includes(value))) {
      throw new FinancialStatementsError('Comparatives must be PRIOR_YTD and/or PRIOR_FY.', 400)
    }
    return {
      entityName, basis, fiscalYear: input.fiscalYear, asOfDate: utc(input.asOfDate),
      currency: currencies[0], accountIds, personalProjectIds: personalWorkspaceIds,
      comparatives: comparatives as ComparativeId[],
      includeDepreciation: Boolean(input.includeDepreciation),
    }
  }

  // ── Sets ──────────────────────────────────────────────────────────────────

  async function listSets(userId: string): Promise<StatementSetSummary[]> {
    const sets = await db.financialStatementSet.findMany({
      where: { userId },
      include: { snapshots: { select: { revision: true }, orderBy: { revision: 'desc' }, take: 1 } },
      orderBy: [{ fiscalYear: 'desc' }, { createdAt: 'desc' }],
    })
    const ownedPersonalProjectIds = await ownedPersonalProjectIdSet(userId, sets)
    return sets.map(set => summarizeSet(set, ownedPersonalProjectIds))
  }

  async function createSet(userId: string, input: StatementSetInput): Promise<StatementSetSummary> {
    return db.$transaction(async txn => {
      const validated = await validateSetInput(userId, input, txn)
      await lockSetAccounts(txn, userId, validated.accountIds)
      const set = await txn.financialStatementSet.create({
        data: { userId, ...validated, waivers: [] },
        include: { snapshots: { select: { revision: true }, orderBy: { revision: 'desc' }, take: 1 } },
      })
      // validateSetInput has just verified every personal project is owned by the caller.
      return summarizeSet(set, new Set(validated.personalProjectIds))
    })
  }

  async function getSet(userId: string, setId: string): Promise<StatementSetSummary> {
    const set = await requireSet(userId, setId)
    return summarizeSet(set, await ownedPersonalProjectIdSet(userId, [set]))
  }

  async function updateSet(userId: string, setId: string, changes: Partial<StatementSetInput>): Promise<StatementSetSummary> {
    return db.$transaction(async txn => {
      const existing = await txn.financialStatementSet.findFirst({
        where: { id: setId, userId },
        include: { snapshots: { select: { revision: true }, orderBy: { revision: 'desc' }, take: 1 } },
      })
      if (!existing) throw new FinancialStatementsError('Record not found.', 404)
      if (existing.status === 'ISSUED') {
        throw new FinancialStatementsError('Issued statement sets are immutable and cannot be edited.', 409)
      }
      const merged: StatementSetInput = {
        entityName: changes.entityName ?? existing.entityName,
        basis: changes.basis ?? existing.basis,
        fiscalYear: changes.fiscalYear ?? existing.fiscalYear,
        asOfDate: changes.asOfDate ?? iso(existing.asOfDate),
        accountIds: changes.accountIds ?? existing.accountIds,
        personalWorkspaceIds: changes.personalWorkspaceIds ?? existing.personalProjectIds,
        comparatives: changes.comparatives ?? existing.comparatives,
        includeDepreciation: changes.includeDepreciation ?? existing.includeDepreciation,
      }
      const validated = await validateSetInput(userId, merged, txn)
      await lockSetAccounts(txn, userId, validated.accountIds)
      const set = await txn.financialStatementSet.update({
        where: { id: existing.id },
        data: { ...validated, status: 'DRAFT' },
        include: { snapshots: { select: { revision: true }, orderBy: { revision: 'desc' }, take: 1 } },
      })
      return summarizeSet(set, new Set(validated.personalProjectIds))
    })
  }

  async function deleteSet(userId: string, setId: string, options: { force?: boolean } = {}): Promise<{ id: string; deleted: true }> {
    await db.$transaction(async txn => {
      const set = await txn.financialStatementSet.findFirst({
        where: { id: setId, userId }, select: { id: true, _count: { select: { snapshots: true } } },
      })
      if (!set) throw new FinancialStatementsError('Record not found.', 404)
      const issuedSnapshots = await txn.financialStatementSnapshot.count({ where: { setId, userId, isDraft: false } })
      if (issuedSnapshots > 0) {
        throw new FinancialStatementsError('Sets with issued snapshots cannot be force-deleted. Issued snapshots are immutable and can only be removed through the erasure path.', 409)
      }
      if (set._count.snapshots > 0 && !options.force) {
        throw new FinancialStatementsError('Set has frozen snapshots. Pass force to delete them with the set.', 409)
      }
      await txn.financialStatementSnapshot.deleteMany({ where: { setId, userId } })
      await txn.financialStatementSet.deleteMany({ where: { id: setId, userId } })
    }, { isolationLevel: 'Serializable', timeout: 15_000 })
    return { id: setId, deleted: true }
  }

  // ── Preview, freeze, issue ────────────────────────────────────────────────

  async function previewWithPriorIssue(tx: Prisma.TransactionClient, userId: string, loaded: LoadedStatements, personalProjectIds: string[]) {
    // Opaque previews and new snapshots must describe the exact groups used
    // in the calculation. Reject invalid inputs instead of relabeling groups.
    const { engine } = loaded
    const ids = new Set([...personalProjectIds, ...engine.scope.personalWorkspaceIds])
    for (const rows of [engine.rows, engine.comparativeRows, engine.debts, engine.balanceItems,
      engine.fixedAssets, engine.escrowEntries, engine.leases]) {
      for (const row of rows ?? []) if (row.workspaceId != null) ids.add(row.workspaceId)
    }
    if ((await ownedProjectIdSet(tx, userId, ids)).size !== ids.size) {
      throw new FinancialStatementsError('A project assignment is unavailable. Review the statement scope and source assignments.', 409)
    }
    const preview = buildStatementsPreview(loaded.engine)
    const fullYear = preview.comparatives?.columns.find(column => column.id === 'PRIOR_FY')
    if (!fullYear || !preview.comparatives) return preview
    const scope = loaded.engine.scope
    const previousYear = scope.fiscalYear - 1
    const snapshot = await tx.financialStatementSnapshot.findFirst({ where: { userId, isDraft: false,
      set: { userId, entityName: scope.entityName ?? '', currency: scope.currency ?? '', fiscalYear: previousYear, asOfDate: utc(`${previousYear}-12-31`) } },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], select: { revision: true, payload: true } })
    if (!snapshot || !snapshot.payload || typeof snapshot.payload !== 'object' || Array.isArray(snapshot.payload)) return preview
    const stored = snapshot.payload as { scope?: { accountIds?: string[]; personalWorkspaceIds?: string[]; includeDepreciation?: boolean };
      incomeStatement?: { netIncomeCents?: number } }
    const netIncomeCents = stored.incomeStatement?.netIncomeCents
    if (typeof netIncomeCents !== 'number' || !Number.isSafeInteger(netIncomeCents)) return preview
    const sameIds = (a: readonly string[] = [], b: readonly string[] = []) => [...a].sort().join('\u0000') === [...b].sort().join('\u0000')
    preview.comparatives.issuedPrior = { revision: snapshot.revision, netIncomeCents, differenceCents: fullYear.incomeStatement.netIncomeCents - netIncomeCents,
      scopeDiffers: !sameIds(stored.scope?.accountIds, scope.accountIds) || !sameIds(stored.scope?.personalWorkspaceIds, scope.personalWorkspaceIds) ||
        stored.scope?.includeDepreciation !== scope.includeDepreciation }
    return preview
  }

  async function saveVarianceNotes(userId: string, setId: string, input: z.output<typeof varianceNotesInput>) {
    return db.$transaction(async tx => {
      const set = await tx.financialStatementSet.findFirst({ where: { id: setId, userId } })
      if (!set) throw new FinancialStatementsError('Record not found.', 404)
      if (set.status === 'ISSUED') {
        throw new FinancialStatementsError('Issued statement sets are immutable and cannot be edited.', 409)
      }
      const stale = () => new FinancialStatementsError('The set changed after review. Reload before saving variance notes.', 409)
      if (set.updatedAt.toISOString() !== input.expectedUpdatedAt) throw stale()
      const timestamp = new Date(Math.max(Date.now(), set.updatedAt.getTime() + 1))
      const existingNotes = readVarianceNotes(set.varianceNotes)
      const notes = input.notes.map(note => existingNotes.find(old => old.lineKey === note.lineKey && old.column === note.column && old.text === note.text) ??
        { ...note, byUserId: userId, at: timestamp.toISOString() })
      const saved = await tx.financialStatementSet.updateMany({ where: { id: setId, userId, updatedAt: set.updatedAt },
        data: { varianceNotes: notes, status: 'DRAFT', updatedAt: timestamp } })
      if (saved.count !== 1) throw stale()
      return { savedCount: notes.length, updatedAt: timestamp.toISOString() }
    })
  }

  async function previewStatements(userId: string, setId: string): Promise<PreviewResult> {
    const set = await requireSet(userId, setId)
    const loaded = await loadStatementInputs(db, userId, set)
    const preview = await previewWithPriorIssue(db, userId, loaded, set.personalProjectIds)
    const roleSuggestions = suggestStatementRoles(
      loaded.categories,
      loaded.engine.rows.map(row => ({ categoryId: row.category?.id ?? null, amountCents: row.amountCents })),
    )
    const improvementSuggestions = suggestImprovements(preview.classified)
    const [anchors, debts, items, taxWarnings] = await Promise.all([
      listAnchors(userId, set.accountIds),
      listDebts(userId),
      listItems(userId),
      closeVelocityEnabled() ? loadScopedTaxWarnings(db, userId, set.fiscalYear, set.accountIds, { through: set.asOfDate, omitLegacy: true }) : undefined,
    ])
    return { set: summarizeSet(set), preview, roleSuggestions, improvementSuggestions, notes: loaded.notes, anchors, debts, items,
      ...(taxWarnings ? { taxWarnings } : {}), varianceNotes: readVarianceNotes(set.varianceNotes) }
  }

  function buildSnapshotPayload(set: StatementSetSummary, loaded: LoadedStatements, preview: StatementsPreview, varianceNotes: VarianceNote[]) {
    const hasDepositEvents = Boolean(loaded.engine.depositEvents?.some(event => event.date <= set.asOfDate))
    const hasDepositIncome = [preview.incomeStatement, ...(preview.comparatives?.columns.map(column => column.incomeStatement) ?? [])]
      .some(statement => statement.revenue.some(group => group.groupId === 'non-cash:deposit-income'))
    const inputsDigest = {
      rows: loaded.engine.rows.map(row => [row.transactionId, row.accountId, row.date, row.amountCents, row.category?.id ?? null, row.workspaceId]),
      anchors: loaded.engine.anchors.map(anchor => [anchor.id, anchor.accountId, anchor.date, anchor.balanceCents, anchor.source]),
      debts: loaded.engine.debts.map(debt => [debt.id, debt.status, debt.balances.map(balance => [balance.id, balance.date, balance.balanceCents])]),
      items: loaded.engine.balanceItems.map(item => [item.id, item.kind, item.date, item.amountCents]),
      roles: loaded.categories.map(category => [category.id, category.statementRole]),
      allocations: [...(loaded.engine.allocationsByLineId ?? new Map<string, AllocationPortionInput[]>())]
        .map(([lineId, portions]) => [lineId, portions.map(portion => [portion.amountCents, portion.treatment])]),
      movements: movementFingerprintRows(loaded.engine.movementMatchesByLineId),
      ...(loaded.engine.fixedAssets?.length ? { fixedAssets: loaded.engine.fixedAssets } : {}),
      ...(loaded.engine.escrowEntries?.length ? { escrowEntries: loaded.engine.escrowEntries } : {}),
      ...(loaded.engine.escrowAnchors?.length ? { escrowAnchors: loaded.engine.escrowAnchors } : {}),
      ...(hasDepositEvents ? { depositEvents: loaded.engine.depositEvents?.filter(event => event.date <= set.asOfDate) } : {}),
    }
    return {
      kind: 'financial-statements',
      version: STATEMENTS_SNAPSHOT_VERSION,
      scope: {
        setId: set.id, entityName: set.entityName, basis: set.basis, fiscalYear: set.fiscalYear,
        asOfDate: set.asOfDate, currency: set.currency, accountIds: set.accountIds,
        personalWorkspaceIds: set.personalWorkspaceIds, comparatives: set.comparatives,
        includeDepreciation: set.includeDepreciation,
      },
      incomeStatement: preview.incomeStatement,
      balanceSheet: preview.balanceSheet,
      debtSchedule: preview.balanceSheet.debts,
      classified: preview.classified,
      bucketTotals: preview.bucketTotals,
      grossActivityCents: preview.grossActivityCents,
      readiness: preview.readiness,
      coverage: preview.coverage,
      rollForward: preview.rollForward,
      ...(preview.comparatives ? { comparatives: preview.comparatives } : {}),
      ...(varianceNotes.length ? { varianceNotes } : {}),
      waivers: loaded.engine.waivers,
      notes: {
        disclaimer: 'Prepared by management. Unaudited; not reviewed or compiled by a CPA.',
        basis: hasDepositIncome ? 'Book, modified cash basis; includes non-cash deposit income where shown in the P&L. Not tax return figures.' : 'Book, cash basis. Not tax return figures.',
        scopeDisclosure: preview.scopeDisclosure,
        asOfDate: set.asOfDate,
        cutoff: `Ledger data through ${set.asOfDate}.`,
        anchorEvidence: loaded.engine.anchors
          .filter(anchor => anchor.evidence)
          .map(anchor => [anchor.accountId, anchor.date, anchor.evidence]),
      },
      inputsDigest,
      inputFingerprints: statementInputFingerprints(loaded),
    }
  }

  async function freezeStatements(
    userId: string,
    setId: string,
    options: { createdByUserId?: string | null; isDraft?: boolean } = {},
  ): Promise<FrozenStatements> {
    if (options.isDraft === false) {
      throw new FinancialStatementsError('Final freeze requires preview-bound approval in the app.', 409)
    }
    try {
      return await db.$transaction(async txn => {
        const set = await txn.financialStatementSet.findFirst({ where: { id: setId, userId } })
        if (!set) throw new FinancialStatementsError('Record not found.', 404)
        await lockSetAccounts(txn, userId, set.accountIds)
        const loaded = await loadStatementInputs(txn, userId, set)
        const summary = summarizeSet({ ...set, snapshots: [] })
        const preview = await previewWithPriorIssue(txn, userId, loaded, set.personalProjectIds)
        const payload = buildSnapshotPayload(summary, loaded, preview, readVarianceNotes(set.varianceNotes))
        const contentHash = hashCanonical(payload)
        const latest = await txn.financialStatementSnapshot.findFirst({ where: { setId, userId }, orderBy: { revision: 'desc' }, select: { revision: true } })
        const created = await txn.financialStatementSnapshot.create({
          data: {
            setId, userId, revision: (latest?.revision ?? 0) + 1, contentHash,
            payload: payload as unknown as Prisma.InputJsonValue, isDraft: true,
            createdByUserId: options.createdByUserId ?? userId,
          },
        })
        const downloadPath = `${STATEMENTS_EXPORT_PATH}?snapshotId=${created.id}&format=pdf`
        return { ...snapshotSummary(created), downloadPath, appUrl: withAppUrl(downloadPath) }
      })
    } catch (error) {
      if (error instanceof FinancialStatementsError) throw error
      if (code(error) === 'P2002' || isSerializationConflict(error)) {
        throw new FinancialStatementsError('The set was revised concurrently. Reload the preview and freeze again.', 409)
      }
      throw error
    }
  }

  function openBlockers(preview: StatementsPreview) {
    return Object.values(preview.readiness.steps).flatMap(step => step.blockers)
      .filter(blocker => !blocker.waived)
      .map(blocker => ({ code: blocker.code, subjectKey: blocker.subjectKey, message: blocker.message, waivable: blocker.waivable }))
  }

  async function issuePreview(userId: string, setId: string): Promise<{ previewHash: string | null; blockers: ReturnType<typeof openBlockers>; ready: boolean }> {
    return db.$transaction(async txn => {
      const set = await txn.financialStatementSet.findFirst({ where: { id: setId, userId } })
      if (!set) throw new FinancialStatementsError('Record not found.', 404)
      const loaded = await loadStatementInputs(txn, userId, set)
      const summary = summarizeSet({ ...set, snapshots: [] })
      const preview = await previewWithPriorIssue(txn, userId, loaded, set.personalProjectIds)
      const blockers = openBlockers(preview)
      const previewHash = blockers.length === 0 ? hashCanonical(buildSnapshotPayload(summary, loaded, preview, readVarianceNotes(set.varianceNotes))) : null
      return { previewHash, blockers, ready: blockers.length === 0 }
    }, { isolationLevel: 'RepeatableRead', timeout: 15_000 })
  }

  async function issueStatements(
    userId: string,
    setId: string,
    previewHash: string,
    attestation: IssueAttestation,
    options: { lockThrough?: boolean } = {},
  ): Promise<FrozenStatements> {
    const name = attestation.name?.trim()
    const title = attestation.title?.trim()
    if (!name || name.length > 200 || !title || title.length > 200) {
      throw new FinancialStatementsError('Owner attestation needs a name and title.', 400)
    }
    try {
      return await db.$transaction(async txn => {
        if (options.lockThrough) await acquirePeriodLockGate(txn, userId, true)
        const set = await txn.financialStatementSet.findFirst({ where: { id: setId, userId } })
        if (!set) throw new FinancialStatementsError('Record not found.', 404)
        await lockSetAccounts(txn, userId, set.accountIds)
        const loaded = await loadStatementInputs(txn, userId, set)
        const summary = summarizeSet({ ...set, snapshots: [] })
        const preview = await previewWithPriorIssue(txn, userId, loaded, set.personalProjectIds)
        const blockers = openBlockers(preview)
        if (blockers.length > 0) {
          throw new FinancialStatementsError(`Statement issue is blocked. ${blockers.map(blocker => blocker.message).join(' ')}`, 409)
        }
        const payload = buildSnapshotPayload(summary, loaded, preview, readVarianceNotes(set.varianceNotes))
        const contentHash = hashCanonical(payload)
        if (contentHash !== previewHash) {
          throw new FinancialStatementsError('The statements changed after preview. Reload and review before issuing.', 409)
        }
        const existing = await txn.financialStatementSnapshot.findFirst({ where: { setId, userId, contentHash, isDraft: false } })
        if (options.lockThrough) await changePeriodLock(txn, userId, { date: summary.asOfDate, source: 'STATEMENT_ISSUE', sourceId: setId,
          reason: 'Owner locked the period when issuing financial statements.' })
        if (existing) {
          const downloadPath = `${STATEMENTS_EXPORT_PATH}?snapshotId=${existing.id}&format=pdf`
          return { ...snapshotSummary(existing), downloadPath, appUrl: withAppUrl(downloadPath) }
        }
        const latest = await txn.financialStatementSnapshot.findFirst({ where: { setId, userId }, orderBy: { revision: 'desc' }, select: { revision: true } })
        const signedAt = new Date().toISOString()
        const created = await txn.financialStatementSnapshot.create({
          data: {
            setId, userId, revision: (latest?.revision ?? 0) + 1, contentHash,
            payload: payload as unknown as Prisma.InputJsonValue, isDraft: false,
            attestation: {
              name, title, signedAt,
              statement: 'I certify that these statements are true and complete to the best of my knowledge.',
            },
            createdByUserId: userId,
          },
        })
        await txn.financialStatementSet.update({ where: { id: setId }, data: { status: 'ISSUED' } })
        const downloadPath = `${STATEMENTS_EXPORT_PATH}?snapshotId=${created.id}&format=pdf`
        return { ...snapshotSummary(created), downloadPath, appUrl: withAppUrl(downloadPath) }
      }, { isolationLevel: 'Serializable', timeout: 15_000 })
    } catch (error) {
      if (error instanceof FinancialStatementsError) throw error
      if (code(error) === 'P2002' || isSerializationConflict(error)) {
        throw new FinancialStatementsError('The set was revised concurrently. Reload the preview and try again.', 409)
      }
      throw error
    }
  }

  async function listSnapshots(userId: string, setId: string): Promise<SnapshotSummary[]> {
    await requireSet(userId, setId)
    const snapshots = await db.financialStatementSnapshot.findMany({
      where: { setId, userId },
      orderBy: { revision: 'desc' },
    })
    return snapshots.map(snapshotSummary)
  }

  async function getSnapshot(userId: string, snapshotId: string) {
    const snapshot = await db.financialStatementSnapshot.findFirst({ where: { id: snapshotId, userId } })
    if (!snapshot) throw new FinancialStatementsError('Record not found.', 404)
    return snapshot
  }

  // ── Balance anchors ───────────────────────────────────────────────────────

  async function listAnchors(userId: string, accountIds?: string[]) {
    if (accountIds?.length) {
      const accounts = await db.account.findMany({ where: { userId, id: { in: accountIds } }, select: { id: true } })
      if (accounts.length !== [...new Set(accountIds)].length) throw new FinancialStatementsError('Record not found.', 404)
    }
    const anchors = await db.accountBalanceAnchor.findMany({
      where: { userId, ...(accountIds?.length ? { accountId: { in: accountIds } } : {}) },
      orderBy: [{ accountId: 'asc' }, { date: 'asc' }],
    })
    return anchors.map(anchor => ({
      id: anchor.id, accountId: anchor.accountId, date: iso(anchor.date),
      balanceCents: centsFromDecimal(anchor.balance), source: anchor.source, evidence: anchor.evidence,
      createdAt: anchor.createdAt.toISOString(),
    }))
  }

  async function createAnchor(userId: string, input: AnchorInput) {
    assertDate(input.date, 'date')
    assertCents(input.balanceCents, 'balanceCents')
    try {
      return await db.$transaction(async txn => {
        await acquirePeriodLockGate(txn, userId, false)
        await lockSetAccounts(txn, userId, [input.accountId])
        const anchor = await txn.accountBalanceAnchor.create({
          data: {
            userId, accountId: input.accountId, date: utc(input.date), balance: DECIMAL_2(input.balanceCents),
            source: input.source, evidence: assertEvidence(input.evidence), createdByUserId: userId,
          },
        })
        return { id: anchor.id, accountId: anchor.accountId, date: iso(anchor.date), balanceCents: input.balanceCents, source: anchor.source, evidence: anchor.evidence }
      })
    } catch (error) {
      if (error instanceof FinancialStatementsError) throw error
      if (code(error) === 'P2002') throw new FinancialStatementsError('An anchor for this account and date already exists.', 409)
      throw error
    }
  }

  async function updateAnchor(userId: string, id: string, changes: Partial<AnchorInput>) {
    const existing = await db.accountBalanceAnchor.findFirst({ where: { id, userId } })
    if (!existing) throw new FinancialStatementsError('Record not found.', 404)
    const data: Prisma.AccountBalanceAnchorUpdateInput = {}
    if (changes.date !== undefined) data.date = utc(assertDate(changes.date, 'date'))
    if (changes.balanceCents !== undefined) data.balance = DECIMAL_2(assertCents(changes.balanceCents, 'balanceCents'))
    if (changes.source !== undefined) data.source = changes.source
    if (changes.evidence !== undefined) data.evidence = assertEvidence(changes.evidence)
    try {
      const anchor = await db.accountBalanceAnchor.update({ where: { id }, data })
      return { id: anchor.id, accountId: anchor.accountId, date: iso(anchor.date), balanceCents: centsFromDecimal(anchor.balance), source: anchor.source, evidence: anchor.evidence }
    } catch (error) {
      if (code(error) === 'P2002') throw new FinancialStatementsError('An anchor for this account and date already exists.', 409)
      throw error
    }
  }

  async function deleteAnchor(userId: string, id: string) {
    const existing = await db.accountBalanceAnchor.findFirst({ where: { id, userId }, select: { id: true } })
    if (!existing) throw new FinancialStatementsError('Record not found.', 404)
    await db.accountBalanceAnchor.delete({ where: { id } })
    return { id, deleted: true as const }
  }

  // ── Debts ─────────────────────────────────────────────────────────────────

  const DEBT_KIND_VALUES = new Set(['MORTGAGE', 'HELOC', 'TERM_LOAN', 'LINE_OF_CREDIT', 'VEHICLE', 'EQUIPMENT', 'OWNER_LOAN', 'OTHER'])
  const DEBT_STATUS_VALUES = new Set(['CURRENT', 'PAST_DUE', 'PAID_OFF'])

  async function requireOwnedProject(userId: string, projectId: string | null | undefined) {
    if (projectId == null) return null
    const project = await db.project.findFirst({ where: { id: projectId, userId }, select: { id: true } })
    if (!project) throw new FinancialStatementsError('Record not found.', 404)
    return projectId
  }

  async function listDebts(userId: string) {
    const debts = await db.debt.findMany({
      where: { userId }, include: { balances: { orderBy: { date: 'asc' } } }, orderBy: { id: 'asc' },
    })
    const ownedProjectIds = await ownedProjectIdSet(db, userId, debts.map(debt => debt.projectId))
    return debts.map(debt => serializeDebt(debt, ownedProjectIds))
  }

  function serializeDebt(debt: {
    id: string; creditor: string; kind: string; projectId: string | null; currency: string;
    originalAmount: Prisma.Decimal | null; originationDate: Date | null; interestRatePct: Prisma.Decimal | null;
    monthlyPayment: Prisma.Decimal | null; maturityDate: Date | null; collateral: string | null;
    status: string; toBeRefinanced: boolean; createdAt: Date; updatedAt: Date;
    balances?: { id: string; date: Date; balance: Prisma.Decimal; evidence: string | null }[];
  }, ownedProjectIds: ReadonlySet<string>) {
    return {
      id: debt.id, creditor: debt.creditor, kind: debt.kind,
      workspaceId: liveProjectId(debt.projectId, ownedProjectIds),
      currency: debt.currency,
      originalAmountCents: debt.originalAmount === null ? null : centsFromDecimal(debt.originalAmount),
      originationDate: debt.originationDate ? iso(debt.originationDate) : null,
      interestRatePct: debt.interestRatePct === null ? null : Number(debt.interestRatePct),
      monthlyPaymentCents: debt.monthlyPayment === null ? null : centsFromDecimal(debt.monthlyPayment),
      maturityDate: debt.maturityDate ? iso(debt.maturityDate) : null,
      collateral: debt.collateral, status: debt.status, toBeRefinanced: debt.toBeRefinanced,
      balances: (debt.balances ?? []).map(balance => ({
        id: balance.id, date: iso(balance.date),
        balanceCents: centsFromDecimal(balance.balance), evidence: balance.evidence,
      })),
    }
  }

  async function createDebt(userId: string, input: DebtInputDto) {
    const creditor = input.creditor?.trim()
    if (!creditor || creditor.length > 200) throw new FinancialStatementsError('Creditor is required.', 400)
    if (!DEBT_KIND_VALUES.has(input.kind)) throw new FinancialStatementsError('kind is invalid.', 400)
    if (input.status !== undefined && !DEBT_STATUS_VALUES.has(input.status)) throw new FinancialStatementsError('status is invalid.', 400)
    if (input.currency !== undefined && !/^[A-Z]{3}$/.test(input.currency)) throw new FinancialStatementsError('currency must be a three-letter code.', 400)
    const projectId = await requireOwnedProject(userId, input.workspaceId)
    const debt = await db.debt.create({
      data: {
        userId, creditor, kind: input.kind, projectId: input.workspaceId ?? null,
        currency: input.currency ?? 'USD',
        originalAmount: input.originalAmountCents !== undefined && input.originalAmountCents !== null ? DECIMAL_2(assertCents(input.originalAmountCents, 'originalAmountCents', { allowNegative: false })) : null,
        originationDate: input.originationDate ? utc(assertDate(input.originationDate, 'originationDate')) : null,
        interestRatePct: input.interestRatePct ?? null,
        monthlyPayment: input.monthlyPaymentCents !== undefined && input.monthlyPaymentCents !== null ? DECIMAL_2(assertCents(input.monthlyPaymentCents, 'monthlyPaymentCents', { allowNegative: false })) : null,
        maturityDate: input.maturityDate ? utc(assertDate(input.maturityDate, 'maturityDate')) : null,
        collateral: input.collateral?.trim() || null,
        status: input.status ?? 'CURRENT',
        toBeRefinanced: Boolean(input.toBeRefinanced),
      },
    })
    return serializeDebt(debt, projectId ? new Set([projectId]) : new Set())
  }

  async function updateDebt(userId: string, debtId: string, changes: Partial<DebtInputDto>) {
    const existing = await db.debt.findFirst({ where: { id: debtId, userId } })
    if (!existing) throw new FinancialStatementsError('Record not found.', 404)
    if (changes.kind !== undefined && !DEBT_KIND_VALUES.has(changes.kind)) throw new FinancialStatementsError('kind is invalid.', 400)
    if (changes.status !== undefined && !DEBT_STATUS_VALUES.has(changes.status)) throw new FinancialStatementsError('status is invalid.', 400)
    if (changes.currency !== undefined && !/^[A-Z]{3}$/.test(changes.currency)) throw new FinancialStatementsError('currency must be a three-letter code.', 400)
    if (changes.workspaceId !== undefined) await requireOwnedProject(userId, changes.workspaceId)
    const data: Prisma.DebtUncheckedUpdateInput = {}
    if (changes.creditor !== undefined) {
      const creditor = changes.creditor.trim()
      if (!creditor || creditor.length > 200) throw new FinancialStatementsError('Creditor is required.', 400)
      data.creditor = creditor
    }
    if (changes.kind !== undefined) data.kind = changes.kind
    if (changes.workspaceId !== undefined) data.projectId = changes.workspaceId
    if (changes.currency !== undefined) data.currency = changes.currency
    if (changes.originalAmountCents !== undefined) data.originalAmount = changes.originalAmountCents === null ? null : DECIMAL_2(assertCents(changes.originalAmountCents, 'originalAmountCents', { allowNegative: false }))
    if (changes.originationDate !== undefined) data.originationDate = changes.originationDate === null ? null : utc(assertDate(changes.originationDate, 'originationDate'))
    if (changes.interestRatePct !== undefined) data.interestRatePct = changes.interestRatePct
    if (changes.monthlyPaymentCents !== undefined) data.monthlyPayment = changes.monthlyPaymentCents === null ? null : DECIMAL_2(assertCents(changes.monthlyPaymentCents, 'monthlyPaymentCents', { allowNegative: false }))
    if (changes.maturityDate !== undefined) data.maturityDate = changes.maturityDate === null ? null : utc(assertDate(changes.maturityDate, 'maturityDate'))
    if (changes.collateral !== undefined) data.collateral = changes.collateral?.trim() || null
    if (changes.status !== undefined) data.status = changes.status
    if (changes.toBeRefinanced !== undefined) data.toBeRefinanced = changes.toBeRefinanced
    const debt = await db.debt.update({ where: { id: debtId }, data })
    return serializeDebt(debt, await ownedProjectIdSet(db, userId, [debt.projectId]))
  }

  async function deleteDebt(userId: string, debtId: string) {
    const existing = await db.debt.findFirst({ where: { id: debtId, userId }, select: { id: true } })
    if (!existing) throw new FinancialStatementsError('Record not found.', 404)
    await db.debt.delete({ where: { id: debtId } })
    return { id: debtId, deleted: true as const }
  }

  async function createDebtBalance(userId: string, debtId: string, input: { date: string; balanceCents: number; evidence?: string | null }) {
    const debt = await db.debt.findFirst({ where: { id: debtId, userId }, select: { id: true, kind: true } })
    if (!debt) throw new FinancialStatementsError('Record not found.', 404)
    if (debt.kind === 'OTHER') {
      throw new FinancialStatementsError('A Debt of kind OTHER is card metadata and takes no balances. Cards appear from their account anchors.', 400)
    }
    assertDate(input.date, 'date')
    assertCents(input.balanceCents, 'balanceCents', { allowNegative: false })
    try {
      const balance = await db.debtBalance.create({
        data: { debtId, date: utc(input.date), balance: DECIMAL_2(input.balanceCents), evidence: assertEvidence(input.evidence) },
      })
      return { id: balance.id, debtId, date: iso(balance.date), balanceCents: input.balanceCents, evidence: balance.evidence }
    } catch (error) {
      if (code(error) === 'P2002') throw new FinancialStatementsError('A balance for this debt and date already exists.', 409)
      throw error
    }
  }

  async function deleteDebtBalance(userId: string, debtId: string, balanceId: string) {
    const debt = await db.debt.findFirst({ where: { id: debtId, userId }, select: { id: true } })
    if (!debt) throw new FinancialStatementsError('Record not found.', 404)
    const balance = await db.debtBalance.findFirst({ where: { id: balanceId, debtId }, select: { id: true } })
    if (!balance) throw new FinancialStatementsError('Record not found.', 404)
    await db.debtBalance.delete({ where: { id: balanceId } })
    return { id: balanceId, deleted: true as const }
  }

  // ── Balance items ─────────────────────────────────────────────────────────

  function serializeItem(item: {
    id: string; projectId: string | null; kind: string; label: string; date: Date;
    amount: Prisma.Decimal; currency?: string; evidence: string | null;
  }, ownedProjectIds: ReadonlySet<string>) {
    return {
      id: item.id,
      workspaceId: liveProjectId(item.projectId, ownedProjectIds),
      kind: item.kind, label: item.label, date: iso(item.date),
      amountCents: centsFromDecimal(item.amount), currency: item.currency, evidence: item.evidence,
    }
  }

  async function listItems(userId: string) {
    const items = await db.balanceItem.findMany({ where: { userId }, orderBy: [{ date: 'asc' }, { id: 'asc' }] })
    const ownedProjectIds = await ownedProjectIdSet(db, userId, items.map(item => item.projectId))
    return items.map(item => serializeItem(item, ownedProjectIds))
  }

  async function createItem(userId: string, input: BalanceItemDto) {
    const label = input.label?.trim()
    if (!label || label.length > 200) throw new FinancialStatementsError('Label is required.', 400)
    await requireOwnedProject(userId, input.workspaceId)
    assertDate(input.date, 'date')
    assertCents(input.amountCents, 'amountCents', { allowNegative: false })
    const item = await db.balanceItem.create({
      data: {
        userId, projectId: input.workspaceId ?? null, kind: input.kind, label, date: utc(input.date),
        amount: DECIMAL_2(input.amountCents), evidence: assertEvidence(input.evidence),
      },
    })
    return { id: item.id, workspaceId: item.projectId, kind: item.kind, label: item.label, date: iso(item.date), amountCents: input.amountCents, evidence: item.evidence }
  }

  async function updateItem(userId: string, id: string, changes: Partial<BalanceItemDto>) {
    const existing = await db.balanceItem.findFirst({ where: { id, userId } })
    if (!existing) throw new FinancialStatementsError('Record not found.', 404)
    if (changes.workspaceId !== undefined) await requireOwnedProject(userId, changes.workspaceId)
    const data: Prisma.BalanceItemUncheckedUpdateInput = {}
    if (changes.label !== undefined) {
      const label = changes.label.trim()
      if (!label || label.length > 200) throw new FinancialStatementsError('Label is required.', 400)
      data.label = label
    }
    if (changes.kind !== undefined) data.kind = changes.kind
    if (changes.workspaceId !== undefined) data.projectId = changes.workspaceId
    if (changes.date !== undefined) data.date = utc(assertDate(changes.date, 'date'))
    if (changes.amountCents !== undefined) data.amount = DECIMAL_2(assertCents(changes.amountCents, 'amountCents', { allowNegative: false }))
    if (changes.evidence !== undefined) data.evidence = assertEvidence(changes.evidence)
    const item = await db.balanceItem.update({ where: { id }, data })
    return { id: item.id, workspaceId: liveProjectId(item.projectId, await ownedProjectIdSet(db, userId, [item.projectId])), kind: item.kind, label: item.label, date: iso(item.date), amountCents: centsFromDecimal(item.amount), evidence: item.evidence }
  }

  async function deleteItem(userId: string, id: string) {
    const existing = await db.balanceItem.findFirst({ where: { id, userId }, select: { id: true } })
    if (!existing) throw new FinancialStatementsError('Record not found.', 404)
    await db.balanceItem.delete({ where: { id } })
    return { id, deleted: true as const }
  }

  // ── Waivers ───────────────────────────────────────────────────────────────

  async function setWaivers(userId: string, setId: string, waivers: WaiverInput[]) {
    const existing = await requireSet(userId, setId)
    if (existing.status === 'ISSUED') {
      throw new FinancialStatementsError('Issued statement sets are immutable and cannot be edited.', 409)
    }
    for (const waiver of waivers) {
      if (!waiver.explanation?.trim()) throw new FinancialStatementsError('A waiver needs a written explanation.', 400)
      assertEvidence(waiver.explanation)
    }
    const updated = await db.financialStatementSet.update({
      where: { id: existing.id },
      data: { waivers: waivers as unknown as Prisma.InputJsonValue, status: 'DRAFT' },
      include: { snapshots: { select: { revision: true }, orderBy: { revision: 'desc' }, take: 1 } },
    })
    return summarizeSet(updated, await ownedPersonalProjectIdSet(userId, [updated]))
  }

  return {
    saveVarianceNotes,
    listSets, createSet, getSet, updateSet, deleteSet,
    previewStatements, freezeStatements, issuePreview, issueStatements, listSnapshots, getSnapshot, setWaivers,
    listAnchors, createAnchor, updateAnchor, deleteAnchor,
    listDebts, createDebt, updateDebt, deleteDebt, createDebtBalance, deleteDebtBalance,
    listItems, createItem, updateItem, deleteItem,
  }
}

function code(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : undefined
}

export const financialStatements = createFinancialStatementsService(prisma)
