/**
 * MCP ledger-split tools (SDD §3.9, §5) — `get_transaction_splits` (read) and
 * `set_transaction_splits` (owner-stated, single row). Both call the one
 * shared split service, so app and MCP parity is by construction.
 *
 * `set_transaction_splits` is owner-stated data entry: it requires an
 * `idempotencyKey` (validated, not stored — see splits-service.ts) and the
 * `expectedSplitRevision` CAS token. A retry whose revision advanced by
 * exactly one and whose lines already match returns the converged state.
 */

import { z } from 'zod/v4'
import { parseCents } from '@/lib/tax-close/types'
import { assertAssignmentsAllowed, BusinessTypeError } from '@/lib/business-type'
import {
  SplitServiceError,
  getTransactionSplits,
  setTransactionSplits,
  type TransactionSplitsState,
} from '@/lib/ledger/splits-service'
import { id, signedAmount } from './finance-data'
import { toLegacyProjectFields } from '@/lib/project-fields-v4'

export const splitLineInput = z.strictObject({
  amount: signedAmount.describe('Signed decimal string for this line; the lines must sum to the transaction amount exactly.'),
  categoryId: id.nullable().optional(),
  projectId: id.nullable().optional().describe('Owned project ID this line belongs to, or null/omit when unassigned.'),
  workspaceId: id.nullable().optional().describe('Deprecated alias for projectId.'),
  debtId: id.nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
}).transform(toLegacyProjectFields)

export const getTransactionSplitsSchema = z.strictObject({ transactionId: id })

export const setTransactionSplitsSchema = z.strictObject({
  transactionId: id,
  expectedSplitRevision: z.number().int().min(0).describe('The splitRevision from get_transaction_splits; a stale value is rejected with SPLIT_REVISION_CONFLICT.'),
  idempotencyKey: z.string().trim().min(1).max(200),
  lines: z.array(splitLineInput).max(50).describe('1 line unsplits (it must equal the transaction amount); 2–50 lines replace the split.'),
})

/** Fixed-2 decimal strings at the MCP boundary, integer cents in the core. */
export function serializeSplitState(state: TransactionSplitsState) {
  return {
    transactionId: state.transactionId,
    splitRevision: state.splitRevision,
    currency: state.currency,
    amount: (state.amountCents / 100).toFixed(2),
    splits: state.splits.map(split => ({
      id: split.id,
      lineId: split.lineId,
      amount: (split.amountCents / 100).toFixed(2),
      categoryId: split.categoryId,
      workspaceId: split.workspaceId,
      debtId: split.debtId,
      sortOrder: split.sortOrder,
      notes: split.notes,
    })),
  }
}

export async function getTransactionSplitsTool(userId: string, input: z.output<typeof getTransactionSplitsSchema>) {
  return serializeSplitState(await getTransactionSplits(userId, input.transactionId))
}

export async function setTransactionSplitsTool(userId: string, input: z.output<typeof setTransactionSplitsSchema>) {
  const workspaceIds = [...new Set(input.lines.flatMap(line => line.workspaceId ? [line.workspaceId] : []))]
  try {
    await assertAssignmentsAllowed(userId, workspaceIds)
  } catch (error) {
    if (error instanceof BusinessTypeError) throw new SplitServiceError('Record not found.', 404)
    throw error
  }
  return serializeSplitState(await setTransactionSplits(userId, input.transactionId, {
    lines: input.lines.map(line => ({
      amountCents: parseCents(line.amount),
      categoryId: line.categoryId,
      workspaceId: line.workspaceId,
      debtId: line.debtId,
      notes: line.notes,
    })),
    expectedSplitRevision: input.expectedSplitRevision,
    idempotencyKey: input.idempotencyKey,
  }))
}
