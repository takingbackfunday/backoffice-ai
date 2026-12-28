import { NextResponse } from 'next/server'
import { authedRoute } from '@/lib/api-handler'
import { badRequest } from '@/lib/api-response'
import { missing } from '@/lib/domain/errors'
import { prisma } from '@/lib/prisma'
import { sourceStatementCheckEnabled } from '@/lib/source-statements/flags'
import { readScopedStatementChecks } from '@/lib/source-statements/read-checks'
import { parseCalendarDateRange } from '@/lib/transactions/query'

/**
 * Return-visit source checks for one account (Increment 2 F4, read-only).
 * Flag-off 404s before any param handling or DB read. A missing, repeated,
 * or empty `accountId` — or a repeated/invalid `dateFrom`/`dateTo` — is a
 * 400; the shared loader owns owner scoping and throws `missing()` for a
 * foreign account, which surfaces as the same 404 as any other miss.
 */
export const GET = authedRoute({
  enabled: () => sourceStatementCheckEnabled(),
  handler: async ({ userId, request }) => {
    const { searchParams } = new URL(request.url)
    const accountIds = searchParams.getAll('accountId')
    if (accountIds.length !== 1 || !accountIds[0].trim()) {
      return badRequest('Choose a single account.')
    }
    const dateFroms = searchParams.getAll('dateFrom')
    if (dateFroms.length > 1) return badRequest('Choose a single dateFrom.')
    const dateTos = searchParams.getAll('dateTo')
    if (dateTos.length > 1) return badRequest('Choose a single dateTo.')
    const dateFrom = dateFroms[0]
    const dateTo = dateTos[0]
    const range = parseCalendarDateRange(dateFrom, dateTo)
    if (!range.ok) return badRequest(range.error)
    const result = await readScopedStatementChecks(prisma, userId, accountIds[0].trim(), {
      ...(dateFrom !== undefined ? { dateFrom } : {}),
      ...(dateTo !== undefined ? { dateTo } : {}),
    })
    if (!result) throw missing()
    return NextResponse.json(
      { asOf: result.asOf, checks: result.checks },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  },
})
