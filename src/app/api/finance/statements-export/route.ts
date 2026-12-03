import { auth, clerkClient } from '@clerk/nextjs/server'
import { NextResponse } from 'next/server'
import { canUseFinance, FINANCE_READ } from '@/lib/mcp/finance-access'
import { financialStatementsEnabled } from '@/lib/financial-statements/config'
import { buildStatementsWorkbook } from '@/lib/financial-statements/render-xlsx'
import { generateStatementsPdf } from '@/lib/financial-statements/render-pdf'
import { FinancialStatementsError, financialStatements } from '@/lib/financial-statements/service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const allowedParameters = new Set(['snapshotId', 'format'])

function failure(message: string, status: number) {
  return NextResponse.json({ data: null, error: message }, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}

/**
 * Renders a stored snapshot only, so preview = download and a re-download is
 * byte-identical. The agent never fetches or forwards these files.
 */
export async function GET(request: Request) {
  try {
    const { userId } = await auth()
    if (!userId) return failure('Unauthorized', 401)
    if (!financialStatementsEnabled(userId)) return failure('Not found', 404)

    const user = await (await clerkClient()).users.getUser(userId)
    if (!canUseFinance([FINANCE_READ], false, user.publicMetadata.role)) return failure('Forbidden', 403)

    const params = new URL(request.url).searchParams
    for (const key of params.keys()) {
      if (!allowedParameters.has(key)) return failure('Unknown query parameter.', 400)
    }
    const snapshotId = params.get('snapshotId')
    if (!snapshotId) return failure('snapshotId is required.', 400)
    const format = params.get('format') ?? 'pdf'
    if (format !== 'pdf' && format !== 'xlsx') return failure('format must be pdf or xlsx.', 400)

    const snapshot = await financialStatements.getSnapshot(userId, snapshotId)
    const row = {
      id: snapshot.id,
      revision: snapshot.revision,
      contentHash: snapshot.contentHash,
      isDraft: snapshot.isDraft,
      createdAt: snapshot.createdAt,
      attestation: snapshot.attestation,
      payload: snapshot.payload,
    }

    const prefix = snapshot.isDraft ? 'backoffice-statements-draft' : 'backoffice-statements'
    if (format === 'xlsx') {
      const body = new Uint8Array(buildStatementsWorkbook(row))
      return new Response(body, {
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${prefix}-${snapshot.revision}.xlsx"`,
          'Content-Length': String(body.byteLength),
          'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }

    const body = new Uint8Array(await generateStatementsPdf(row))
    return new Response(body, {
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${prefix}-${snapshot.revision}.pdf"`,
        'Content-Length': String(body.byteLength),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    if (error instanceof FinancialStatementsError) return failure(error.message, error.status)
    // Do not return raw database errors or log financial payloads.
    console.error('[statements-export] failed')
    return failure('Backoffice could not build the statements export.', 500)
  }
}
