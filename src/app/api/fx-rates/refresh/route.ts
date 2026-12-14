import { refreshFx } from '@/lib/refresh-fx'
import { auth } from '@clerk/nextjs/server'
import { ok, unauthorized, serverError } from '@/lib/api-response'
import { logger } from '@/lib/log'

export async function POST() {
  try {
    const { userId } = await auth()
    if (!userId) return unauthorized()

    return ok(await refreshFx())
  } catch (err) {
    logger.error('fx-rates-refresh', 'POST error', { message: err instanceof Error ? err.message : String(err) })
    return serverError('Failed to refresh FX rates')
  }
}
