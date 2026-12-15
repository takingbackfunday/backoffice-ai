-- No inference about past imports. Only newly confirmed repeats carry evidence.
ALTER TABLE "Transaction" ADD COLUMN "importOverlap" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ReviewItemState" ADD COLUMN "factsVersion" TEXT;
ALTER TABLE "FinancialReview" ADD COLUMN "preparedVersion" TEXT;
