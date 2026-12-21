import { z } from 'zod'
import { badRequest, created, ok } from '@/lib/api-response'
import { mileage } from '@/lib/mileage/server'
import { propertyAccountingRoute, readJsonBody } from '../property-accounting/_lib'
import { day } from '../fixed-assets/route'
import { projectFilter, withProjectAlias, withProjectId } from '@/lib/project-fields'

export const milesString = z.string().trim().regex(/^\d+(\.\d{1,2})?$/, 'Miles must be a decimal with at most 2dp')

export const MileageBodySchema = withProjectAlias(z.strictObject({
  workspaceId: z.string().min(1).max(128).nullable().optional(),
  date: day,
  origin: z.string().trim().min(1).max(500),
  destination: z.string().trim().min(1).max(500),
  purpose: z.string().trim().min(1).max(500),
  miles: milesString,
  roundTrip: z.boolean().optional(),
  vehicleLabel: z.string().trim().min(1).max(100),
  notes: z.string().max(500).nullable().optional(),
  provenance: z.enum(['APP', 'OWNER_STATED']).optional(),
  entryDate: day.optional(),
}))

const yearParam = (value: string | null) => {
  if (value === null || value === '') return undefined
  const year = Number(value)
  return Number.isInteger(year) && year >= 1900 && year <= 2100 ? year : NaN
}

/** Trip list for the filters in the query string. Read-only. */
export const GET = propertyAccountingRoute(async ({ userId, request }) => {
  const params = new URL(request.url).searchParams
  const filter = projectFilter(params)
  if (!filter.ok) return badRequest(filter.error)
  const year = yearParam(params.get('year'))
  if (typeof year === 'number' && Number.isNaN(year)) return badRequest('year must be a four-digit year.')
  const trips = await mileage.listMileageTrips(userId, {
    workspaceId: filter.projectId ?? undefined,
    year,
    vehicleLabel: params.get('vehicleLabel') ?? undefined,
  })
  const response = ok(trips.map(row => withProjectId(row)))
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})

/** Log one trip. `recordedAs` is forced by the service (reconstructed when late/owner-stated). */
export const POST = propertyAccountingRoute(async ({ userId, request }) => {
  const parsed = MileageBodySchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  return created(withProjectId(await mileage.createMileageTrip(userId, parsed.data)))
})
