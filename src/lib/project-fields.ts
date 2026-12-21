import { z } from 'zod'
import { assignmentConflict, normalizeProjectFields } from './project-aliases'

/** Normalize before Zod strips unknown keys. Preserve omission vs explicit null. */
export function withProjectAlias<T extends z.ZodTypeAny>(schema: T, target: 'legacy' | 'canonical' = 'legacy') {
  return z.preprocess((input, ctx) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return input
    const normalized = normalizeProjectFields(input, target)
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: assignmentConflict })
      return z.NEVER
    }
    return normalized
  }, schema)
}

/** Repeated keys and empty filters must never turn into an unfiltered request. */
export function projectFilter(params: URLSearchParams | { projectId?: string | string[]; workspaceId?: string | string[] }) {
  const values = (key: 'projectId' | 'workspaceId') => {
    if (params instanceof URLSearchParams) return params.getAll(key)
    const value = params[key]
    return value === undefined ? [] : Array.isArray(value) ? value : [value]
  }
  const current = values('projectId'), legacy = values('workspaceId')
  if (current.length > 1 || legacy.length > 1 ||
      (current.length && legacy.length && current[0] !== legacy[0])) {
    return { ok: false, error: assignmentConflict } as const
  }
  const projectId = current[0] ?? legacy[0]
  if (projectId !== undefined && (!projectId.trim() || projectId.length > 128)) {
    return { ok: false, error: 'Invalid project filter.' } as const
  }
  return { ok: true, projectId } as const
}

/** Apply only to a live DTO, never to arbitrary stored JSON. */
export function withProjectId<T extends { workspaceId?: string | null }>(row: T) {
  return { ...row, projectId: row.workspaceId }
}

export function withWorkspaceId<T extends { projectId: string | null }>(row: T) {
  return { ...row, workspaceId: row.projectId }
}

export function withProjectRelation<T extends { projectId: string | null; project: unknown }>(row: T) {
  return { ...withWorkspaceId(row), workspace: row.project }
}

/** Redact a relation when its owner cannot be verified as the caller. */
type ProjectRow = {
  projectId: string | null
  project: { id: string; userId?: string | null } | null | undefined
}

export function redactProjectRelation<T extends ProjectRow>(userId: string, row: T) {
  if (row.project?.userId === userId && row.project.id === row.projectId) return row
  const sanitized = { ...row }
  if ('projectId' in sanitized) sanitized.projectId = null
  if ('project' in sanitized) sanitized.project = null
  return sanitized
}

export function withOwnedProjectRelation<T extends ProjectRow>(userId: string, row: T) {
  return withProjectRelation(redactProjectRelation(userId, row))
}

/** Keep the public id/name shape when the owner was selected only for authorization. */
export function withOwnedProjectSummary<T extends ProjectRow & { project: { id: string; name: string } | null }>(userId: string, row: T) {
  const { project, ...rest } = redactProjectRelation(userId, row)
  return withProjectRelation({ ...rest, project: project ? { id: project.id, name: project.name } : null })
}

export function withPersonalProjectIds<T extends { personalWorkspaceIds: string[] }>(row: T) {
  return { ...row, personalProjectIds: row.personalWorkspaceIds }
}
