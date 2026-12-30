import { auth, clerkClient } from '@clerk/nextjs/server'
import { NextResponse } from 'next/server'
import { z } from 'zod/v4'
import { projectFilter } from '@/lib/project-fields'
import { canUseFinance, FINANCE_READ } from '@/lib/mcp/finance-access'
import {
  buildAccountantWorkbook, buildFinanceExport, excelFilename, FinanceExportInputError, XLSX_CONTENT_TYPE,
} from '@/lib/mcp/finance-report'
import { saveAccountantHandoff } from '@/lib/finance-export-snapshots/service'
import {
  accountantExportErrorResponse, dataResponse, readJsonBody, requireFinanceUserId,
} from './_auth'
import {
  accountantExportScopeSchema, normalizeAccountantExportScopeInput, toAccountantExportScopeInput,
} from './_scope'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const scalarParameters = ['dateFrom', 'dateTo', 'projectId', 'workspaceId', 'unassigned', 'businessOnly']
const allowedParameters = new Set([...scalarParameters, 'accountId'])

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

  const filter = projectFilter(params)
  if (!filter.ok) throw new FinanceExportInputError(filter.error, 400)
  const { projectId } = filter
  const unassigned = params.get('unassigned')
  const businessOnly = params.get('businessOnly')
  if (businessOnly !== null && businessOnly !== 'true') {
    throw new FinanceExportInputError('businessOnly must be true when supplied.', 400)
  }
  if (businessOnly === 'true' && unassigned !== null) {
    throw new FinanceExportInputError('businessOnly and unassigned cannot be combined.', 400)
  }
  if (projectId !== undefined && unassigned !== null) {
    throw new FinanceExportInputError('projectId and unassigned cannot be combined.', 400)
  }
  if (unassigned !== null && unassigned !== 'true') {
    throw new FinanceExportInputError('unassigned must be true when supplied.', 400)
  }

  return {
    dateFrom, dateTo, accountIds,
    ...(projectId !== undefined ? { projectId } : unassigned === 'true' ? { projectId: null } : {}),
    ...(businessOnly === 'true' ? { businessOnly: true } : {}),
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
        'Content-Type': XLSX_CONTENT_TYPE,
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

const SaveBodySchema = z.strictObject({
  scope: accountantExportScopeSchema,
  expectedPreviewHash: z.string(),
  label: z.string().nullable().optional(),
})

/** Save an immutable, preview-hash-bound handoff revision; returns metadata only. */
export async function POST(request: Request) {
  try {
    const userId = await requireFinanceUserId()
    const parsed = SaveBodySchema.safeParse(
      normalizeAccountantExportScopeInput(await readJsonBody(request)),
    )
    if (!parsed.success) {
      return failure(parsed.error.issues[0]?.message ?? 'Invalid request body.', 400)
    }
    const saved = await saveAccountantHandoff(userId, {
      scope: toAccountantExportScopeInput(parsed.data.scope),
      expectedPreviewHash: parsed.data.expectedPreviewHash,
      ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
    })
    return dataResponse(saved, 201)
  } catch (error) {
    return accountantExportErrorResponse(error, 'Backoffice could not save the accountant export.')
  }
}
