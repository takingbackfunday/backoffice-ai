import { z } from 'zod/v4'

// Domain ReviewDetail uses Zod 3. MCP descriptors require Zod 4 schemas.
const closeReference = z.object({
  closeId: z.string(), periodId: z.string(), period: z.string(),
  status: z.enum(['UNVERIFIED', 'RECONCILED', 'OWNER_ATTESTED', 'NEEDS_REVIEW', 'MISMATCHED']),
})
const count = z.number().int().nonnegative()
export const coverageEvidenceFields = {
  statementEvidence: z.object({
    months: count, bankReconciled: count, ownerAttested: count, mismatched: count, unresolved: count,
  }).optional(),
  overlappingCloses: z.array(closeReference).optional(),
  mismatchedClose: closeReference.optional(),
  evidenceBasisUnavailable: z.boolean().optional(),
  archivedAt: z.string().nullable().optional(),
  institutionName: z.string().nullable().optional(),
  bankAccountHint: z.string().nullable().optional(),
  accountRef: z.string().optional(),
}
