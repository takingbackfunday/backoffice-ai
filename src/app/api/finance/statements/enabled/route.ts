import { auth } from '@clerk/nextjs/server'
import { ok, unauthorized } from '@/lib/api-response'
import { financialStatementsEnabled } from '@/lib/financial-statements/config'

/** Server-authoritative flag for the sidebar entry; never 404s. */
export async function GET() {
  const { userId } = await auth()
  if (!userId) return unauthorized()
  return ok({ enabled: financialStatementsEnabled(userId) })
}
