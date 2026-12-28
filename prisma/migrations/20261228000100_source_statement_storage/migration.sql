-- Increment 2 F1 (bank-to-books automatic bank check): source statement
-- storage safeguards. Additive only: SourceStatementBatch (one uploaded
-- statement delivery) and SourceStatementLine (one original bank row).
-- NO filename and NO raw file are stored. Owner is derived through the
-- restricted Account relation; supersession and import-batch provenance are
-- same-account composite FKs. Immutability, insert validation, cycle/lock
-- checks and the single restricted operator owner-purge are installed
-- separately by docs/sql/source-statement-guard.sql (`pnpm db:guards`).
-- Rehearsed on a disposable Postgres only; NOT applied to production.
-- Generated with `prisma migrate diff --from-migrations --to-schema`.

-- CreateEnum
CREATE TYPE "SourceStatementBasis" AS ENUM ('DECLARED_PERIOD', 'OBSERVED_SPAN', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "SourceStatementCompleteness" AS ENUM ('COMPLETE', 'INCOMPLETE', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "SourceStatementCurrencyBasis" AS ENUM ('ACCOUNT', 'DECLARED');

-- CreateEnum
CREATE TYPE "SourceStatementReasonCode" AS ENUM ('WRONG_MAPPING', 'CORRECTED_FILE');

-- CreateEnum
CREATE TYPE "SourceStatementLineOutcome" AS ENUM ('INSERTED', 'MATCHED_EXISTING', 'SOURCE_ONLY', 'EXCLUDED_OWNER', 'AMBIGUOUS_PENDING');

-- CreateTable
CREATE TABLE "SourceStatementBatch" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "fileIndex" INTEGER NOT NULL,
    "fileCount" INTEGER NOT NULL,
    "requestDigest" TEXT NOT NULL,
    "evidenceDigest" TEXT NOT NULL,
    "parserVersion" TEXT NOT NULL,
    "inputCount" INTEGER NOT NULL,
    "basis" "SourceStatementBasis" NOT NULL,
    "completeness" "SourceStatementCompleteness" NOT NULL,
    "declaredPeriodStart" DATE,
    "declaredPeriodEnd" DATE,
    "declaredOpeningBalance" DECIMAL(14,2),
    "hasDeclaredOpeningBalance" BOOLEAN NOT NULL DEFAULT false,
    "declaredClosingBalance" DECIMAL(14,2),
    "hasDeclaredClosingBalance" BOOLEAN NOT NULL DEFAULT false,
    "declaredCredits" DECIMAL(14,2),
    "hasDeclaredCredits" BOOLEAN NOT NULL DEFAULT false,
    "declaredDebits" DECIMAL(14,2),
    "hasDeclaredDebits" BOOLEAN NOT NULL DEFAULT false,
    "currency" TEXT NOT NULL,
    "currencyBasis" "SourceStatementCurrencyBasis" NOT NULL DEFAULT 'ACCOUNT',
    "insertedCount" INTEGER,
    "matchedExistingCount" INTEGER,
    "sourceOnlyCount" INTEGER,
    "excludedCount" INTEGER,
    "lockedCount" INTEGER,
    "unreadableCount" INTEGER,
    "rejectedCount" INTEGER,
    "ambiguousCount" INTEGER,
    "importBatchId" TEXT,
    "supersedesBatchId" TEXT,
    "reasonCode" "SourceStatementReasonCode",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SourceStatementBatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SourceStatementLine" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "sourceOrdinal" INTEGER NOT NULL,
    "date" DATE NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "descriptionOriginal" TEXT NOT NULL,
    "bankHash" TEXT NOT NULL,
    "occurrence" INTEGER NOT NULL,
    "transactionId" TEXT,
    "outcome" "SourceStatementLineOutcome" NOT NULL,
    "reasonCode" "SourceStatementReasonCode",
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SourceStatementLine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SourceStatementBatch_accountId_declaredPeriodStart_declared_idx" ON "SourceStatementBatch"("accountId", "declaredPeriodStart", "declaredPeriodEnd");

-- CreateIndex
CREATE INDEX "SourceStatementBatch_accountId_createdAt_idx" ON "SourceStatementBatch"("accountId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SourceStatementBatch_accountId_id_key" ON "SourceStatementBatch"("accountId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SourceStatementBatch_accountId_deliveryId_fileIndex_key" ON "SourceStatementBatch"("accountId", "deliveryId", "fileIndex");

-- CreateIndex
CREATE UNIQUE INDEX "SourceStatementBatch_accountId_supersedesBatchId_key" ON "SourceStatementBatch"("accountId", "supersedesBatchId");

-- CreateIndex
CREATE INDEX "SourceStatementLine_accountId_bankHash_occurrence_idx" ON "SourceStatementLine"("accountId", "bankHash", "occurrence");

-- CreateIndex
CREATE INDEX "SourceStatementLine_transactionId_idx" ON "SourceStatementLine"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "SourceStatementLine_batchId_sourceOrdinal_key" ON "SourceStatementLine"("batchId", "sourceOrdinal");

-- CreateIndex
CREATE UNIQUE INDEX "SourceStatementLine_batchId_transactionId_key" ON "SourceStatementLine"("batchId", "transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "ImportBatch_accountId_id_key" ON "ImportBatch"("accountId", "id");

-- AddForeignKey
ALTER TABLE "SourceStatementBatch" ADD CONSTRAINT "SourceStatementBatch_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceStatementBatch" ADD CONSTRAINT "SourceStatementBatch_accountId_importBatchId_fkey" FOREIGN KEY ("accountId", "importBatchId") REFERENCES "ImportBatch"("accountId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceStatementBatch" ADD CONSTRAINT "SourceStatementBatch_accountId_supersedesBatchId_fkey" FOREIGN KEY ("accountId", "supersedesBatchId") REFERENCES "SourceStatementBatch"("accountId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SourceStatementLine" ADD CONSTRAINT "SourceStatementLine_accountId_batchId_fkey" FOREIGN KEY ("accountId", "batchId") REFERENCES "SourceStatementBatch"("accountId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;
