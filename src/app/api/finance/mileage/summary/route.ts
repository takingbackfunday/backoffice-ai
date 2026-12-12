import { badRequest, ok } from '@/lib/api-response'
import { mileage } from '@/lib/mileage/server'
import { propertyAccountingRoute } from '../../property-accounting/_lib'

/** IRS-rate mileage summary (Schedule E Line 6 figure source). Read-only. */
export const GET = propertyAccountingRoute(async ({ userId, request }) => {
  const params = new URL(request.url).searchParams
  const yearRaw = params.get('year')
  const year = yearRaw === null || yearRaw === '' ? undefined : Number(yearRaw)
  if (year !== undefined && (!Number.isInteger(year) || year < 1900 || year > 2100)) {
    return badRequest('year must be a four-digit year.')
  }
  const response = ok(await mileage.getMileageSummary(userId, {
    year,
    workspaceId: params.get('workspaceId') ?? undefined,
  }))
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
