import { ok } from '@/lib/api-response'
import { fixedAssets } from '@/lib/fixed-assets/server'
import { propertyAccountingRoute } from '../../../property-accounting/_lib'
import { withProjectId } from '@/lib/project-fields'

/** Recommended MACRS schedule + mid-quarter check for one asset. Read-only. */
export const GET = propertyAccountingRoute(async ({ userId, params }) => {
  const result = await fixedAssets.previewDepreciationSchedule(userId, params.id)
  const response = ok({ ...result, asset: withProjectId(result.asset) })
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
