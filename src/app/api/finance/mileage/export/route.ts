import { badRequest } from '@/lib/api-response'
import { mileage } from '@/lib/mileage/server'
import { mileageTripsToCsv } from '@/lib/mileage/csv'
import { propertyAccountingRoute } from '../../property-accounting/_lib'

/** CSV download of logged trips (`?year=` optional). Read-only. */
export const GET = propertyAccountingRoute(async ({ userId, request }) => {
  const params = new URL(request.url).searchParams
  const yearRaw = params.get('year')
  const year = yearRaw === null || yearRaw === '' ? undefined : Number(yearRaw)
  if (year !== undefined && (!Number.isInteger(year) || year < 1900 || year > 2100)) {
    return badRequest('year must be a four-digit year.')
  }
  const trips = await mileage.listMileageTrips(userId, {
    year,
    workspaceId: params.get('workspaceId') ?? undefined,
    vehicleLabel: params.get('vehicleLabel') ?? undefined,
  })
  return new Response(mileageTripsToCsv(trips), {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="mileage-${year ?? 'all'}.csv"`,
      'Cache-Control': 'private, no-store',
    },
  })
})
