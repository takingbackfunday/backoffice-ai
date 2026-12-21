const pairs = [
  ['projectId', 'workspaceId'],
  ['targetProjectId', 'targetWorkspaceId'],
  ['suggestedProjectId', 'suggestedWorkspaceId'],
  ['defaultProjectId', 'defaultWorkspaceId'],
  ['personalProjectIds', 'personalWorkspaceIds'],
  ['targetProjectIds', 'targetWorkspaceIds'],
] as const

export const assignmentConflict = 'Conflicting assignment fields.'

/** Shallow only: nested payloads, custom weights and stored snapshots are opaque. */
export function normalizeProjectFields(input: object, target: 'canonical' | 'legacy') {
  const result: Record<string, unknown> = { ...input }
  for (const pair of pairs) {
    const [keep, alias] = target === 'canonical' ? pair : [pair[1], pair[0]]
    if (result[keep] === undefined) delete result[keep]
    if (result[alias] === undefined) {
      delete result[alias]
      continue
    }
    const a = result[keep], b = result[alias]
    if (Object.hasOwn(result, keep) && a !== b &&
      !(Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((id, i) => id === b[i]))) {
      return null
    }
    result[keep] = b
    delete result[alias]
  }
  return result
}
