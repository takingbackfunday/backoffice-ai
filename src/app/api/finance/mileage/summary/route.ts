import { badRequest, ok } from '@/lib/api-response'
import { mileage } from '@/lib/mileage/server'
import { propertyAccountingRoute } from '../../property-accounting/_lib'
import { projectFilter, withProjectId } from '@/lib/project-fields'

/** IRS-rate mileage summary (Schedule E Line 6 figure source). Read-only. */
export const GET = propertyAccountingRoute(async ({ userId, request }) => {
  const params = new URL(request.url).searchParams
  const filter = projectFilter(params)
  if (!filter.ok) return badRequest(filter.error)
  const yearRaw = params.get('year')
  const year = yearRaw === null || yearRaw === '' ? undefined : Number(yearRaw)
  if (year !== undefined && (!Number.isInteger(year) || year < 1900 || year > 2100)) {
    return badRequest('year must be a four-digit year.')
  }
  const summary = await mileage.getMileageSummary(userId, {
    year,
    workspaceId: filter.projectId ?? undefined,
  })
  const response = ok({ ...summary, periods: summary.periods.map(row => withProjectId(row)) })
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
