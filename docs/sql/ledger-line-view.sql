-- LedgerLine view (SDD accounting-depth Phase 2 §3.9) — the raw-SQL twin of
-- src/lib/ledger/ledger-lines.ts. Expands "Transaction" rows into ledger lines:
-- an unsplit row yields one line; a row with "TransactionSplit" children yields
-- one line per split and none for the parent.
--
-- Columns:
--   "lineId"        transactionId, or 'transactionId:splitId' for split lines
--   "userId"        the account owner (extra vs. the TS contract, so owner
--                   filters never need a join — rule 5)
--   "date"          UTC calendar day (YYYY-MM-DD)
--   "amountCents"   signed integer cents; the sign is part of the value.
--                   A stored numeric NaN (corrupt data) yields NULL here
--                   instead of a cast error; the row stays visible
--
-- Only raw-SQL consumers read this view; the app and MCP aggregate through the
-- pure expansion. Reapply after every schema push (idempotent). Disposable
-- databases only until the Phase 2 DDL reaches production (Checkpoint F).

BEGIN;

DROP VIEW IF EXISTS "LedgerLine";
CREATE VIEW "LedgerLine" AS
SELECT
  t."id" AS "lineId",
  t."id" AS "transactionId",
  NULL::text AS "splitId",
  t."accountId",
  a."userId" AS "userId",
  t."date"::date AS "date",
  (NULLIF(t."amount", 'NaN'::numeric) * 100)::bigint AS "amountCents",
  t."categoryId",
  t."projectId" AS "projectId",
  t."payeeId",
  t."description"
FROM "Transaction" t
JOIN "Account" a ON a."id" = t."accountId"
WHERE NOT EXISTS (SELECT 1 FROM "TransactionSplit" s WHERE s."transactionId" = t."id")
UNION ALL
SELECT
  t."id" || ':' || s."id" AS "lineId",
  t."id" AS "transactionId",
  s."id" AS "splitId",
  t."accountId",
  a."userId" AS "userId",
  t."date"::date AS "date",
  (NULLIF(s."amount", 'NaN'::numeric) * 100)::bigint AS "amountCents",
  s."categoryId",
  s."projectId" AS "projectId",
  t."payeeId",
  t."description"
FROM "Transaction" t
JOIN "Account" a ON a."id" = t."accountId"
JOIN "TransactionSplit" s ON s."transactionId" = t."id";

COMMIT;
