import type { Prisma } from '@/generated/prisma/client'

type Tx = Prisma.TransactionClient

export interface SourceStatementPurgeResult {
  batchesDeleted: number
  linesDeleted: number
}

export interface SourceStatementOwnerCounts {
  batches: number
  lines: number
}

/**
 * The single restricted operator purge path for source statement evidence
 * (Increment 2 F1). Delegates to the SECURITY DEFINER database function
 * installed by docs/sql/source-statement-guard.sql, which is the only
 * sanctioned writer for evidence deletes: it locks the owner's Account
 * rows FOR UPDATE, transaction-locally enables the guard bypass, deletes
 * the owner's lines first, then the owner's complete batch chains
 * including superseded batches, and verifies zero rows remain for that
 * owner before returning counts. Other owners are never touched.
 *
 * Trust boundary (honest scope): the GUC plus SECURITY DEFINER function
 * protects against ACCIDENTAL application/ORM deletes — the guard triggers
 * make everyday writes fail loudly. It is NOT privilege separation against
 * a writer holding the table-owner role (as the Neon app role does today):
 * such a role could set the GUC itself. True separation requires deploying
 * the app under a non-owner role without DELETE/TRUNCATE on these tables,
 * with purge EXECUTE granted only to the operator role. That role split is
 * a pre-F2 / production deployment gate and must be in place before
 * capture is enabled. See docs/sql/source-statement-guard.sql.
 *
 * This is an operator path, not a request path: F1 exposes it through no
 * route, and it intentionally does NOT consult
 * SOURCE_STATEMENT_CHECK_ENABLED — erasure must remain possible while the
 * check feature is off. Call it inside a transaction when composing with
 * other operator writes; standalone it runs in its own transaction.
 */
export async function purgeSourceStatementsForOwner(
  tx: Tx,
  userId: string,
): Promise<SourceStatementPurgeResult> {
  const ownerId = userId.trim()
  if (!ownerId) throw new Error('purgeSourceStatementsForOwner requires a non-empty owner userId.')
  const rows = await tx.$queryRaw<{ batches_deleted: number | bigint; lines_deleted: number | bigint }[]>`
    SELECT "batches_deleted", "lines_deleted"
    FROM public.backoffice_purge_source_statements_for_owner(${ownerId})`
  const row = rows[0]
  return {
    batchesDeleted: Number(row?.batches_deleted ?? 0),
    linesDeleted: Number(row?.lines_deleted ?? 0),
  }
}

/**
 * Owner-scoped remaining-rows probe, used to verify a purge (and by tests).
 * Owner is derived through the account relation, never from a denormalized
 * stamp on the evidence rows.
 */
export async function countSourceStatementsForOwner(
  tx: Tx,
  userId: string,
): Promise<SourceStatementOwnerCounts> {
  const ownerId = userId.trim()
  if (!ownerId) throw new Error('countSourceStatementsForOwner requires a non-empty owner userId.')
  const rows = await tx.$queryRaw<{ batches: number | bigint; lines: number | bigint }[]>`
    SELECT
      (SELECT count(*) FROM "SourceStatementBatch" b
        JOIN "Account" a ON a.id = b."accountId" WHERE a."userId" = ${ownerId}) AS batches,
      (SELECT count(*) FROM "SourceStatementLine" l
        JOIN "SourceStatementBatch" b ON b.id = l."batchId"
        JOIN "Account" a ON a.id = b."accountId" WHERE a."userId" = ${ownerId}) AS lines`
  const row = rows[0]
  return { batches: Number(row?.batches ?? 0), lines: Number(row?.lines ?? 0) }
}
