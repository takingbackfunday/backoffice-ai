-- CreateEnum
CREATE TYPE "BusinessType" AS ENUM ('personal', 'property', 'freelance');

-- AlterTable
ALTER TABLE "UserPreference" ADD COLUMN "businessType" "BusinessType";

-- Backfill only explicit, compatible legacy JSON values. This does not seed
-- categories or move any ledger/project history. Missing, unknown, legacy
-- 'both', or conflicting CLIENT/PROPERTY histories stay NULL and require the
-- owner to choose before type-specific writes are enabled.
UPDATE "UserPreference" up
SET "businessType" = (up.data->>'businessType')::"BusinessType"
WHERE up."businessType" IS NULL
  AND up.data->>'businessType' IN ('personal', 'property', 'freelance')
  AND NOT EXISTS (
    SELECT 1
    FROM "Project" p
    WHERE p."userId" = up."userId"
      AND (
        (up.data->>'businessType' = 'personal' AND p."type" IN ('CLIENT', 'PROPERTY'))
        OR (up.data->>'businessType' = 'property' AND p."type" = 'CLIENT')
        OR (up.data->>'businessType' = 'freelance' AND p."type" = 'PROPERTY')
      )
  );
