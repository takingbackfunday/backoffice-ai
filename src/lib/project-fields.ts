import { z } from 'zod'

/** Normalize before Zod strips unknown keys. Preserve omission vs explicit null. */
export function withProjectAlias<T extends z.ZodTypeAny>(schema: T) {
  return z.preprocess((input, ctx) => {
    if (!input || typeof input !== 'object' || !('projectId' in input)) return input
    const { projectId, ...rest } = input
    if ('workspaceId' in rest && rest.workspaceId !== projectId) {
      ctx.addIssue({ code: 'custom', message: 'Conflicting assignment fields.' })
      return z.NEVER
    }
    return { ...rest, workspaceId: projectId }
  }, schema)
}

export function withWorkspaceId<T extends { projectId: string | null }>(row: T) {
  return { ...row, workspaceId: row.projectId }
}
