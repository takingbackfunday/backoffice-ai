/**
 * Shared-overhead proration policy service (R1): owner-saved, versioned
 * `OverheadProrationPolicy` per tax close.
 *
 * Writes are app-only (attended routes call `savePolicy`/`deletePolicy`);
 * MCP exposes read/preview only. Saving a policy validates that every
 * target is an owned STANDARD property, bumps `revision`, and never
 * mutates ledger rows or allocations — the report workpaper is the only
 * consumer.
 */

import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { isScheduleUnit } from '@/lib/workspaces/accounting-role'
import { TaxCloseServiceError } from './service'
import { buildTaxCloseReport } from './report'
import {
  ProrationError, ProrationPolicyInput, ProrationResult, ProrationTargetInfo,
  prorateSharedOverhead, sharedOverheadPool,
} from './proration'

// Re-exported for existing callers; the definition lives in the
// import-free flag module so server components can read it DB-free.
export { propertyAccountingEnabled } from './property-accounting'

type PolicyRow = {
  id: string
  taxCloseId: string
  revision: number
  method: string
  targetProjectIds: string[]
  customWeights: unknown
  timeWeighted: boolean
  includeLand: boolean
  updatedByUserId: string
  updatedAt: Date
}

export type OverheadProrationPolicyRecord = Omit<PolicyRow, 'updatedAt' | 'customWeights' | 'targetProjectIds'> & {
  targetWorkspaceIds: string[]
  customWeights: Record<string, number> | null
  updatedAt: string
}

export function normalizeCustomWeights(raw: unknown): Record<string, number> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, number> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) return null
    out[key] = value
  }
  return out
}

export function serializePolicy(row: PolicyRow): OverheadProrationPolicyRecord {
  return {
    id: row.id,
    taxCloseId: row.taxCloseId,
    revision: row.revision,
    method: row.method,
    targetWorkspaceIds: row.targetProjectIds,
    customWeights: normalizeCustomWeights(row.customWeights),
    timeWeighted: row.timeWeighted,
    includeLand: row.includeLand,
    updatedByUserId: row.updatedByUserId,
    updatedAt: row.updatedAt.toISOString(),
  }
}

function toPolicyInput(row: PolicyRow): ProrationPolicyInput {
  return {
    method: row.method as ProrationPolicyInput['method'],
    targetWorkspaceIds: row.targetProjectIds,
    customWeights: normalizeCustomWeights(row.customWeights),
    timeWeighted: row.timeWeighted,
    includeLand: row.includeLand,
  }
}

const targetSelect = {
  id: true, type: true, accountingRole: true,
  propertyProfile: {
    select: {
      propertyType: true, squareFootage: true, purchaseDate: true, disposedDate: true,
      units: { select: { squareFootage: true } },
    },
  },
} satisfies Prisma.ProjectSelect

type TargetRow = Prisma.ProjectGetPayload<{ select: typeof targetSelect }>

function targetInfo(row: TargetRow, grossRentCents: number): ProrationTargetInfo {
  const profile = row.propertyProfile
  const unitSquareFootage = (profile?.units ?? []).reduce<number>((sum, unit) => sum + (unit.squareFootage ?? 0), 0)
  const purchase = profile?.purchaseDate
  return {
    workspaceId: row.id,
    propertyType: profile?.propertyType ?? null,
    unitCount: profile?.units?.length ?? 0,
    squareFootage: unitSquareFootage > 0 ? unitSquareFootage : (profile?.squareFootage ?? null),
    grossRentCents,
    purchaseDate: purchase ? (purchase instanceof Date ? purchase.toISOString().slice(0, 10) : String(purchase).slice(0, 10)) : null,
    disposedDate: profile?.disposedDate ? (profile.disposedDate instanceof Date ? profile.disposedDate.toISOString().slice(0, 10) : String(profile.disposedDate).slice(0, 10)) : null,
  }
}

/**
 * Load and validate proration targets: every ID must be an owned STANDARD
 * property. Missing or foreign IDs fail closed as not-found.
 */
export async function loadProrationTargets(
  db: Prisma.TransactionClient,
  userId: string,
  workspaceIds: string[],
  grossRentById: Map<string, number> = new Map(),
): Promise<ProrationTargetInfo[]> {
  if (!workspaceIds.length) throw new TaxCloseServiceError('Select at least one target property for proration.', 400)
  const rows = await db.project.findMany({
    where: { userId, id: { in: workspaceIds } },
    select: targetSelect,
    orderBy: { id: 'asc' },
  })
  const byId = new Map(rows.map(row => [row.id, row]))
  const targets: ProrationTargetInfo[] = []
  for (const workspaceId of workspaceIds) {
    const row = byId.get(workspaceId)
    if (!row) throw new TaxCloseServiceError('Record not found.', 404)
    if (!isScheduleUnit(row)) {
      throw new TaxCloseServiceError(`Proration targets must be standard properties; ${workspaceId} is not eligible.`, 400)
    }
    targets.push(targetInfo(row, grossRentById.get(workspaceId) ?? 0))
  }
  return targets
}

async function requireOwnedClose(db: Prisma.TransactionClient, userId: string, closeId: string) {
  const close = await db.taxClose.findFirst({ where: { id: closeId, userId }, select: { id: true, taxYear: true } })
  if (!close) throw new TaxCloseServiceError('Record not found.', 404)
  return close
}

export type SaveProrationPolicyInput = ProrationPolicyInput & { expectedRevision?: number }

export async function getPolicy(
  userId: string,
  closeId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<OverheadProrationPolicyRecord | null> {
  await requireOwnedClose(db, userId, closeId)
  const row = await db.overheadProrationPolicy.findUnique({ where: { taxCloseId: closeId } })
  if (!row || row.userId !== userId) return null
  return serializePolicy(row)
}

/**
 * Create/replace the policy for a close. Attended/app-only: callers must
 * come through an attended route. Bumps revision; a stale
 * `expectedRevision` conflicts instead of overwriting.
 */
export async function savePolicy(
  userId: string,
  closeId: string,
  input: SaveProrationPolicyInput,
  updatedByUserId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<OverheadProrationPolicyRecord> {
  await requireOwnedClose(db, userId, closeId)
  // Validate targets against the live workspace table before writing.
  await loadProrationTargets(db, userId, input.targetWorkspaceIds)
  if (input.method === 'CUSTOM_WEIGHTS') {
    const weights = normalizeCustomWeights(input.customWeights)
    if (!weights || input.targetWorkspaceIds.some(id => !weights[id])) {
      throw new TaxCloseServiceError('CUSTOM_WEIGHTS proration needs a positive integer weight for every target property.', 400)
    }
    input = { ...input, customWeights: weights }
  }
  const existing = await db.overheadProrationPolicy.findUnique({ where: { taxCloseId: closeId } })
  if (existing && existing.userId !== userId) throw new TaxCloseServiceError('Record not found.', 404)
  if (input.expectedRevision !== undefined) {
    const current = existing?.revision ?? 0
    if (current !== input.expectedRevision) {
      throw new TaxCloseServiceError('The proration policy changed after it was read. Reload it and try again.', 409)
    }
  }
  const data = {
    userId,
    method: input.method,
    targetProjectIds: input.targetWorkspaceIds,
    // JsonNull (not null/undefined) so switching method clears stale weights on update.
    customWeights: input.method === 'CUSTOM_WEIGHTS' ? (input.customWeights ?? Prisma.JsonNull) : Prisma.JsonNull,
    timeWeighted: input.timeWeighted ?? true,
    includeLand: input.includeLand ?? false,
    updatedByUserId,
  }
  const row = existing
    ? await db.overheadProrationPolicy.update({
        where: { id: existing.id },
        data: { ...data, revision: existing.revision + 1 },
      })
    : await db.overheadProrationPolicy.create({ data: { ...data, taxCloseId: closeId } })
  return serializePolicy(row)
}

export async function deletePolicy(
  userId: string,
  closeId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<boolean> {
  await requireOwnedClose(db, userId, closeId)
  const existing = await db.overheadProrationPolicy.findUnique({ where: { taxCloseId: closeId } })
  if (!existing || existing.userId !== userId) return false
  await db.overheadProrationPolicy.delete({ where: { id: existing.id } })
  return true
}

/**
 * Simulate a policy (saved or ad-hoc) against the live report without
 * writing anything. The pool and gross-rent weights come from the
 * unprorated workpaper the report would otherwise present.
 */
export async function previewProration(
  userId: string,
  closeId: string,
  policyOverride?: ProrationPolicyInput,
  deps: {
    db?: Prisma.TransactionClient
    loadReport?: typeof buildTaxCloseReport
  } = {},
): Promise<{
  policy: OverheadProrationPolicyRecord | ProrationPolicyInput | null
  result: ProrationResult | null
  error: string | null
}> {
  const db = deps.db ?? prisma
  const loadReport = deps.loadReport ?? buildTaxCloseReport
  const close = await requireOwnedClose(db, userId, closeId)
  const saved = await db.overheadProrationPolicy.findUnique({ where: { taxCloseId: closeId } })
  const policyRow = saved && saved.userId === userId ? saved : null
  const policy = policyOverride ?? (policyRow ? toPolicyInput(policyRow) : null)
  if (!policy) return { policy: null, result: null, error: null }

  const report = await loadReport(userId, closeId)
  // Gross-rent weights use the unprorated Line 3 totals; when a policy is
  // already applied in the report, Line 3 is unaffected by proration (the
  // overhead pool only carries expense lines), so this stays exact.
  const grossRentById = new Map<string, number>()
  for (const property of report.scheduleE.properties) {
    const line3 = property.lines.find(entry => entry.lineCode === 'LINE_3_RENTS')
    if (line3) grossRentById.set(property.workspaceId, line3.directCashCents + line3.directNonCashCents)
  }
  try {
    const targets = await loadProrationTargets(db, userId, policy.targetWorkspaceIds, grossRentById)
    const pool = report.prorationSchedule && 'pool' in report.prorationSchedule
      ? report.prorationSchedule.pool
      : sharedOverheadPool(report.scheduleE)
    const result = prorateSharedOverhead({ policy, targets, pool, taxYear: close.taxYear })
    return { policy: policyRow && !policyOverride ? serializePolicy(policyRow) : policy, result, error: null }
  } catch (error) {
    if (error instanceof ProrationError) return { policy, result: null, error: error.message }
    throw error
  }
}
