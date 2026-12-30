import { previewAccountantHandoff } from '@/lib/finance-export-snapshots/service'
import {
  accountantExportErrorResponse, dataResponse, failure, readJsonBody, requireFinanceUserId,
} from '../_auth'
import {
  accountantExportScopeSchema, normalizeAccountantExportScopeInput, toAccountantExportScopeInput,
} from '../_scope'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Build the handoff preview once (no DB writes) and return its hash for a later save. */
export async function POST(request: Request) {
  try {
    const userId = await requireFinanceUserId()
    const parsed = accountantExportScopeSchema.safeParse(
      normalizeAccountantExportScopeInput(await readJsonBody(request)),
    )
    if (!parsed.success) {
      return failure(parsed.error.issues[0]?.message ?? 'Invalid request body.', 400)
    }
    const preview = await previewAccountantHandoff(userId, toAccountantExportScopeInput(parsed.data))
    return dataResponse(preview)
  } catch (error) {
    return accountantExportErrorResponse(error, 'Backoffice could not build the accountant export preview.')
  }
}
