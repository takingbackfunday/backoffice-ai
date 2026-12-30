import { listAccountantHandoffs } from '@/lib/finance-export-snapshots/service'
import {
  accountantExportErrorResponse, dataResponse, requireFinanceUserId,
} from '../_auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Owner-scoped saved-version metadata, newest first — never payload or workbook bytes. */
export async function GET() {
  try {
    const userId = await requireFinanceUserId()
    const items = await listAccountantHandoffs(userId)
    return dataResponse(items)
  } catch (error) {
    return accountantExportErrorResponse(error, 'Backoffice could not load saved accountant exports.')
  }
}
