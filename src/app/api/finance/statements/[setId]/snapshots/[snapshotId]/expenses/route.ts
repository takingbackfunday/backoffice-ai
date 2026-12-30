import { z } from 'zod'
import { badRequest, conflict, notFound, ok } from '@/lib/api-response'
import { financialStatements } from '@/lib/financial-statements/service'
import type { StatementsPreview } from '@/lib/financial-statements/types'
import { hashCanonical } from '@/lib/tax-close/snapshot'
import { projectExpenses } from '@/components/financial-statements/project-expenses'
import type { SavedIncomeStatement } from '@/components/financial-statements/snapshot-expenses'
import { statementsRoute } from '../../../../_lib'

const id = z.string().min(1).max(128)
const paramsSchema = z.object({ setId: id, snapshotId: id })

// Snapshot-only read. The set may now have different dates, accounts or
// classifications. Return just the income statement and its evidence projection.
export const GET = statementsRoute(async ({ userId, params }) => {
  const parsed = paramsSchema.safeParse(params)
  if (!parsed.success) return badRequest('Invalid statement reference.')
  const { setId, snapshotId } = parsed.data
  const row = await financialStatements.getSnapshot(userId, snapshotId)
  if (row.setId !== setId) return notFound()
  const saved = row.payload as unknown as Pick<StatementsPreview, 'classified' | 'incomeStatement'> & {
    kind: string
    scope: StatementsPreview['scope'] & { setId: string }
  }
  if (saved?.kind !== 'financial-statements' || saved.scope?.setId !== setId ||
    !saved.scope.currency || !Array.isArray(saved.scope.accountIds) || !saved.incomeStatement ||
    !Array.isArray(saved.classified) || hashCanonical(row.payload) !== row.contentHash) {
    return conflict('Expense details are unavailable for this revision.')
  }
  const label = `${row.isDraft ? 'Draft' : 'Issued'} revision ${row.revision}`
  const response = ok<SavedIncomeStatement>({
    statement: saved.incomeStatement, currency: saved.scope.currency,
    expenseDetails: projectExpenses(saved, label),
  })
  response.headers.set('Cache-Control', 'private, no-store')
  return response
})
