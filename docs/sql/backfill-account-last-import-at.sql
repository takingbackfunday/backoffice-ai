-- MX-R1.4c: backfill Account.lastImportAt from the latest ImportBatch per account.
--
-- /api/transactions/import has set lastImportAt on every successful commit
-- since 2026-10-08 (90e1c6c8), but batches imported before that fix left the
-- column null. This statement is idempotent: it only fills nulls or advances
-- a stale timestamp. Run once against production Neon with explicit owner
-- approval (Phase A Gate 1) — do not run this from this repository checkout
-- against a local or throwaway database and expect it to describe prod.
--
-- Expected effect on the audited TY2025 owner: the 26 accounts whose
-- lastImportAt is null despite 101 ImportBatch rows gain their latest batch
-- timestamp; accounts with an accurate lastImportAt are untouched.

UPDATE "Account" a
SET "lastImportAt" = b.latest
FROM (
  SELECT "accountId", MAX("createdAt") AS latest
  FROM "ImportBatch"
  GROUP BY "accountId"
) b
WHERE a.id = b."accountId"
  AND (a."lastImportAt" IS NULL OR a."lastImportAt" < b.latest);
