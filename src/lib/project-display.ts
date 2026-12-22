/**
 * Read a project assignment from a service DTO.
 *
 * Live dualized routes emit canonical `projectId` alongside legacy
 * `workspaceId`; older shapes and stored/historical JSON (allocation
 * batches, frozen snapshots, saved payloads) may carry only the legacy key
 * and must be read as stored. Canonical wins when present — including an
 * explicit `null` (a deliberate clear) — legacy is the fallback when read.
 * Outgoing writes use canonical keys only (see the callers).
 */
export type ProjectIdLike = { projectId?: string | null; workspaceId?: string | null }

export function projectIdOf(value: ProjectIdLike | null | undefined): string | null {
  if (!value) return null
  if (value.projectId !== undefined) return value.projectId ?? null
  return value.workspaceId ?? null
}

export type ProjectNameLike = { projectName?: string | null; workspaceName?: string | null }

/** Read a live project name with the same canonical-null semantics as projectIdOf. */
export function projectNameOf(value: ProjectNameLike | null | undefined): string | null {
  if (!value) return null
  if (value.projectName !== undefined) return value.projectName ?? null
  return value.workspaceName ?? null
}

export type ProjectAssignmentLike = ProjectIdLike & ProjectNameLike

/**
 * Normalize a live dual-spelling assignment and rebuild both mirrors from the
 * selected canonical values. Never use this to rewrite stored/historical JSON.
 */
export function projectAssignmentFields(value: ProjectAssignmentLike | null | undefined) {
  const projectId = projectIdOf(value)
  const projectName = projectNameOf(value)
  return { projectId, workspaceId: projectId, projectName, workspaceName: projectName }
}
