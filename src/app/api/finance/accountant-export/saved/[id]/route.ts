import {
  getAccountantHandoffDownload, XLSX_CONTENT_TYPE,
} from '@/lib/finance-export-snapshots/service'
import { accountantExportErrorResponse, requireFinanceUserId } from '../../_auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Download the exact stored workbook bytes for one saved revision (never rebuilt). */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const userId = await requireFinanceUserId()
    const { id } = await params
    const download = await getAccountantHandoffDownload(userId, id)
    const body = new Uint8Array(download.bytes)

    return new Response(body, {
      headers: {
        'Content-Type': XLSX_CONTENT_TYPE,
        'Content-Disposition': `attachment; filename="${download.filename}"`,
        'Content-Length': String(download.bytes.byteLength),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    return accountantExportErrorResponse(error, 'Backoffice could not download the saved accountant export.')
  }
}
