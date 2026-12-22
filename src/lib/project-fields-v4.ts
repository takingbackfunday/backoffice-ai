import type { z } from 'zod/v4'
import { assignmentConflict, normalizeProjectFields } from './project-aliases'

// MCP publishes the input JSON schema. Declare both optional spellings there,
// then reduce to the service's existing shape before hashing or writing.
function projectTransform(target: 'canonical' | 'legacy') {
  return <T extends object>(value: T, ctx: z.RefinementCtx): T => {
    const normalized = normalizeProjectFields(value, target)
    if (!normalized) {
      ctx.addIssue({ code: 'custom', message: assignmentConflict })
      return value
    }
    return normalized as T
  }
}

export const toLegacyProjectFields = projectTransform('legacy')
export const toCanonicalProjectFields = projectTransform('canonical')
