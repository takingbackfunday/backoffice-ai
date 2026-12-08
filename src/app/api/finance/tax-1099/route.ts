import { authedRoute } from '@/lib/api-handler'
import { badRequest, notFound, ok } from '@/lib/api-response'
import { tax1099Enabled } from '@/lib/tax-1099/config'
import { loadTax1099Report } from '@/lib/tax-1099/service'
import { Tax1099Error } from '@/lib/tax-1099/thresholds'

/** 1099 readiness report for a tax year (flag-gated; 404 while dark). */
export const GET = authedRoute({
  handler: async ({ userId, request }) => {
    if (!tax1099Enabled()) return notFound()
    const yearRaw = new URL(request.url).searchParams.get('year')
    const taxYear = yearRaw === null ? new Date().getUTCFullYear() : Number(yearRaw)
    if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > 2100) {
      return badRequest('year must be a valid tax year')
    }
    try {
      const { report, scopeSource, accountIds } = await loadTax1099Report(userId, taxYear)
      return ok({ ...report, scopeSource, accountCount: accountIds.length })
    } catch (err) {
      if (err instanceof Tax1099Error) return badRequest(err.message)
      throw err
    }
  },
})
