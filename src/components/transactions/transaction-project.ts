import type { Project } from '@/generated/prisma/client'
import type { TransactionWithRelations } from '@/types'

/** Canonical (`projectId`/`project`) plus legacy (`workspaceId`/`workspace`) mirrors on live payloads. */
export interface LegacyProjectFields {
  projectId?: string | null
  workspaceId?: string | null
  project?: Project | null
  workspace?: Project | null
}

/**
 * Canonical key wins whenever it is present — including an explicit `null`,
 * which must never fall back to a stale legacy value. The legacy key only
 * fills in when the canonical key is absent entirely.
 */
export function pickProjectId(source: LegacyProjectFields): string | null | undefined {
  if (Object.hasOwn(source, 'projectId')) return source.projectId ?? null
  if (Object.hasOwn(source, 'workspaceId')) return source.workspaceId ?? null
  return undefined
}

export function pickProject(source: LegacyProjectFields): Project | null | undefined {
  if (Object.hasOwn(source, 'project')) return source.project ?? null
  if (Object.hasOwn(source, 'workspace')) return source.workspace ?? null
  return undefined
}

/** Filter value from a payload that may carry both spellings; explicit canonical null = no filter. */
export function resolveFilterProjectId(source: {
  projectId?: string | null
  workspaceId?: string | null
}): string | undefined {
  const picked = pickProjectId(source)
  return picked ? picked : undefined
}

type SplitWithProject = NonNullable<TransactionWithRelations['splits']>[number] & LegacyProjectFields

function normalizeSplit(split: SplitWithProject): NonNullable<TransactionWithRelations['splits']>[number] {
  const rest = { ...split }
  delete rest.workspace
  delete rest.workspaceId
  return {
    ...rest,
    projectId: pickProjectId(split) ?? rest.projectId ?? null,
    project: pickProject(split) ?? rest.project ?? null,
  }
}

/**
 * Coerce a live REST/SSR row onto the canonical DTO: fill `projectId`/`project`
 * from legacy mirrors only when the canonical key is absent (null wins), and
 * drop the legacy keys so renders and optimistic updates see one spelling.
 */
export function normalizeTransactionRow(
  row: TransactionWithRelations & LegacyProjectFields,
): TransactionWithRelations {
  const rest = { ...row }
  delete rest.workspace
  delete rest.workspaceId
  const normalized: TransactionWithRelations = {
    ...rest,
    projectId: pickProjectId(row) ?? rest.projectId ?? null,
    project: pickProject(row) ?? rest.project ?? null,
  }
  if (rest.splits) normalized.splits = rest.splits.map(normalizeSplit)
  return normalized
}

export function normalizeTransactionRows(
  rows: (TransactionWithRelations & LegacyProjectFields)[],
): TransactionWithRelations[] {
  return rows.map(normalizeTransactionRow)
}
