/** Mileage query helpers. Outgoing filters/exports always use the canonical `projectId` key; reading assignments uses `projectIdOf` from `@/lib/project-display`. */
export type ProjectOption = { id: string; name: string }

/** Canonical mileage list/summary/export query. Omitted filters stay omitted. */
export function buildMileageQuery(input: { year?: string; projectId?: string | null }): URLSearchParams {
  const query = new URLSearchParams()
  if (input.year) query.set('year', input.year)
  if (input.projectId) query.set('projectId', input.projectId)
  return query
}
