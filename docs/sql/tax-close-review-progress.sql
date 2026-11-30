-- Additive deployment prerequisite. Do not run as part of local verification.
CREATE TABLE IF NOT EXISTS "TaxCloseReviewProgress" (
  "closeId" TEXT PRIMARY KEY REFERENCES "TaxClose"("id") ON DELETE CASCADE,
  "revision" INTEGER NOT NULL,
  "state" JSONB NOT NULL
);
