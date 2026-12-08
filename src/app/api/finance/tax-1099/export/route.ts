import { NextResponse } from 'next/server'
import { authedRoute } from '@/lib/api-handler'
import { badRequest, notFound } from '@/lib/api-response'
import { tax1099Enabled } from '@/lib/tax-1099/config'
import { loadTax1099Report } from '@/lib/tax-1099/service'
import { tax1099ReportToCsv } from '@/lib/tax-1099/export-csv'
import { Tax1099Error } from '@/lib/tax-1099/thresholds'

/**
 * Attended CSV download of the 1099 readiness report (SDD §3.13.8).
 * The app never sends or files it; the owner downloads and hands it to
 * their preparer outside the app.
 */
export const GET = authedRoute({
  handler: async ({ userId, request }) => {
    if (!tax1099Enabled()) return notFound()
    const yearRaw = new URL(request.url).searchParams.get('year')
    const taxYear = yearRaw === null ? new Date().getUTCFullYear() : Number(yearRaw)
    if (!Number.isInteger(taxYear) || taxYear < 2000 || taxYear > 2100) {
      return badRequest('year must be a valid tax year')
    }
    try {
      const { report } = await loadTax1099Report(userId, taxYear)
      return new NextResponse(tax1099ReportToCsv(report), {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="tax-1099-${taxYear}.csv"`,
        },
      })
    } catch (err) {
      if (err instanceof Tax1099Error) return badRequest(err.message)
      throw err
    }
  },
})
