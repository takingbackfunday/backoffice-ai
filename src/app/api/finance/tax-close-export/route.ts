import { auth, clerkClient } from '@clerk/nextjs/server'
import { NextResponse } from 'next/server'
import { canUseFinance, FINANCE_READ } from '@/lib/mcp/finance-access'
import { taxCloseEnabled } from '@/lib/mcp/tax-close-data'
import { buildTaxCloseWorkbook, getTaxCloseSnapshot } from '@/lib/tax-close/report'
import { TaxCloseServiceError } from '@/lib/tax-close/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const allowedParameters = new Set(['snapshotId'])

function failure(message: string, status: number) {
  return NextResponse.json({ data: null, error: message }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}

export async function GET(request: Request) {
  try {
    if (!taxCloseEnabled()) return failure('Not found', 404)

    const { userId } = await auth()
    if (!userId) return failure('Unauthorized', 401)

    const user = await (await clerkClient()).users.getUser(userId)
    if (!canUseFinance([FINANCE_READ], false, user.publicMetadata.role)) return failure('Forbidden', 403)

    const params = new URL(request.url).searchParams
    for (const key of params.keys()) {
      if (!allowedParameters.has(key)) return failure('Unknown query parameter.', 400)
    }
    const snapshotId = params.get('snapshotId')
    if (!snapshotId) return failure('snapshotId is required.', 400)

    const snapshot = await getTaxCloseSnapshot(userId, snapshotId)
    const workbook = buildTaxCloseWorkbook(snapshot)
    const body = new Uint8Array(workbook)

    return new Response(body, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="backoffice-tax-close-${snapshot.revision}.xlsx"`,
        'Content-Length': String(body.byteLength),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    if (error instanceof TaxCloseServiceError) return failure(error.message, error.status)
    // Do not return raw database errors or log financial payloads.
    console.error('[tax-close-export] failed')
    return failure('Backoffice could not build the tax-close export.', 500)
  }
}
