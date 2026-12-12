import { ok } from '@/lib/api-response'
import { fixedAssets } from '@/lib/fixed-assets/server'
import { propertyAccountingRoute } from '../../../property-accounting/_lib'

/** Recommended MACRS schedule + mid-quarter check for one asset. Read-only. */
export const GET = propertyAccountingRoute(async ({ userId, params }) => {
  const response = ok(await fixedAssets.previewDepreciationSchedule(userId, params.id))
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
