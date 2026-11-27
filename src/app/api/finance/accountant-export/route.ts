import { auth, clerkClient } from '@clerk/nextjs/server'
import { NextResponse } from 'next/server'
import { canUseFinance, FINANCE_READ } from '@/lib/mcp/finance-access'
import {
  buildAccountantWorkbook, buildFinanceExport, excelFilename, FinanceExportInputError,
} from '@/lib/mcp/finance-report'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const allowedParameters = new Set(['dateFrom', 'dateTo', 'accountId', 'projectId', 'unassigned'])
const scalarParameters = ['dateFrom', 'dateTo', 'projectId', 'unassigned']

function failure(message: string, status: number) {
  return NextResponse.json({ data: null, error: message }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}

function parseQuery(request: Request) {
  const params = new URL(request.url).searchParams
  for (const key of params.keys()) {
    if (!allowedParameters.has(key)) throw new FinanceExportInputError('Unknown query parameter.', 400)
  }
  for (const key of scalarParameters) {
    if (params.getAll(key).length > 1) throw new FinanceExportInputError(`Duplicate query parameter: ${key}.`, 400)
  }

  const dateFrom = params.get('dateFrom')
  const dateTo = params.get('dateTo')
  const accountIds = params.getAll('accountId')
  if (!dateFrom || !dateTo) throw new FinanceExportInputError('dateFrom and dateTo are required.', 400)
  if (!accountIds.length) throw new FinanceExportInputError('At least one accountId is required.', 400)

  const projectId = params.get('projectId')
  const unassigned = params.get('unassigned')
  if (projectId !== null && unassigned !== null) {
    throw new FinanceExportInputError('projectId and unassigned cannot be combined.', 400)
  }
  if (unassigned !== null && unassigned !== 'true') {
    throw new FinanceExportInputError('unassigned must be true when supplied.', 400)
  }

  return {
    dateFrom, dateTo, accountIds,
    ...(projectId !== null ? { projectId } : unassigned === 'true' ? { projectId: null } : {}),
  }
}

export async function GET(request: Request) {
  try {
    const { userId } = await auth()
    if (!userId) return failure('Unauthorized', 401)

    const user = await (await clerkClient()).users.getUser(userId)
    if (!canUseFinance([FINANCE_READ], false, user.publicMetadata.role)) return failure('Forbidden', 403)

    const dataset = await buildFinanceExport(userId, parseQuery(request))
    const workbook = buildAccountantWorkbook(dataset)
    const body = new Uint8Array(workbook)

    return new Response(body, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${excelFilename(dataset.scope)}"`,
        'Content-Length': String(body.byteLength),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    if (error instanceof FinanceExportInputError) return failure(error.message, error.status)
    // Do not return raw database errors or log financial payloads.
    console.error('[accountant-export] failed')
    return failure('Backoffice could not build the accountant export.', 500)
  }
}