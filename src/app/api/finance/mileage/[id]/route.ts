import { z } from 'zod'
import { badRequest, ok } from '@/lib/api-response'
import { mileage } from '@/lib/mileage/server'
import { propertyAccountingRoute, readJsonBody } from '../../property-accounting/_lib'
import { day } from '../../fixed-assets/route'
import { milesString } from '../route'
import { withProjectAlias, withProjectId } from '@/lib/project-fields'

const ChangesSchema = withProjectAlias(z.strictObject({
  workspaceId: z.string().min(1).max(128).nullable().optional(),
  date: day.optional(),
  origin: z.string().trim().min(1).max(500).optional(),
  destination: z.string().trim().min(1).max(500).optional(),
  purpose: z.string().trim().min(1).max(500).optional(),
  miles: milesString.optional(),
  roundTrip: z.boolean().optional(),
  vehicleLabel: z.string().trim().min(1).max(100).optional(),
  notes: z.string().max(500).nullable().optional(),
  provenance: z.enum(['APP', 'OWNER_STATED']).optional(),
  entryDate: day.optional(),
}))

/** Edit a trip (notes-only edits ride through period locks in the service). */
export const PATCH = propertyAccountingRoute(async ({ userId, request, params }) => {
  const parsed = ChangesSchema.safeParse(await readJsonBody(request))
  if (!parsed.success) return badRequest(parsed.error.issues.map(issue => issue.message).join('; '))
  return ok(withProjectId(await mileage.updateMileageTrip(userId, params.id, parsed.data)))
})

/** Delete a trip (period-lock checked in the service). */
export const DELETE = propertyAccountingRoute(async ({ userId, params }) => {
  return ok(await mileage.deleteMileageTrip(userId, params.id))
})
