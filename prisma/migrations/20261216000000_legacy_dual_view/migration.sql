-- Temporary display-only cohort marker for pre-Stage-B business owners.
-- Business owners with ledger history at upgrade see Bank view vs Business view
-- + Undecided until all undecided business rows are decided or acknowledged.
-- New sign-ups stay false. This marker never enters accounting math.
ALTER TABLE "UserPreference"
ADD COLUMN "legacyDualView" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "legacyDualViewAcknowledgedAt" TIMESTAMP(3);

UPDATE "UserPreference" up
SET "legacyDualView" = true
WHERE up."businessType" IN ('freelance', 'property')
  AND EXISTS (
    SELECT 1
    FROM "Account" a
    JOIN "Transaction" t ON t."accountId" = a.id
    WHERE a."userId" = up."userId"
  );
