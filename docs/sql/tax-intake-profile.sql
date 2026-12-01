-- Additive deployment prerequisite. Do not run against production during verification.
CREATE TABLE public."TaxIntakeProfile" (
  "userId" TEXT NOT NULL,
  "taxYear" INTEGER NOT NULL,
  "revision" TEXT NOT NULL,
  "answers" JSONB NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TaxIntakeProfile_pkey" PRIMARY KEY ("userId", "taxYear")
);
