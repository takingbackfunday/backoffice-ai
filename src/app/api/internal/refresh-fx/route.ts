import { refreshFx } from '@/lib/refresh-fx'
import { ok, unauthorized, serverError } from '@/lib/api-response'
import { logger } from '@/lib/log'

export async function POST(request: Request) {
  const secret = request.headers.get('x-cron-secret')
  if (!secret || secret !== process.env.INTERNAL_CRON_SECRET) return unauthorized()
  try {
    return ok(await refreshFx())
  } catch (error) {
    logger.error('refresh-fx', 'Scheduled refresh failed', { message: String(error) })
    return serverError('Failed to refresh FX rates')
  }
}
