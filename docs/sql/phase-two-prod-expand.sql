-- Phase 2 production schema expansion (ledger lines & splits).
-- Generated with `prisma migrate diff` from `e59f467` (the live v329 schema,
-- Phase 1 already applied) to the Checkpoint A Phase 2 datamodel.
--
-- Everything is strictly additive and backward-compatible with the running
-- v329 release: `Transaction.splitRevision` defaults to 0, the allocation
-- columns are nullable, and the new table is unused until the Checkpoint B
-- code deploys. No backfill is required and no existing row changes.
--
-- Intentionally non-idempotent: unexpected schema state must stop the rollout.
-- Apply with a client that stops on the first error.
--
-- Run `docs/sql/period-lock-guard.sql` immediately after this file (it
-- re-installs the dated-write guard and now covers "TransactionSplit"), then
-- `docs/sql/ledger-line-view.sql` and `docs/sql/split-sum-guard.sql`.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- AlterTable
ALTER TABLE "Transaction" ADD COLUMN     "splitRevision" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "AllocationSet" ADD COLUMN     "sourceSplitRevision" INTEGER;

-- AlterTable
ALTER TABLE "AllocationLine" ADD COLUMN     "splitId" TEXT;

-- CreateTable
CREATE TABLE "TransactionSplit" (
    "id" TEXT NOT NULL,
    "transactionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "amount" DECIMAL(12,2) NOT NULL,
    "categoryId" TEXT,
    "projectId" TEXT,
    "debtId" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TransactionSplit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "TransactionSplit_transactionId_idx" ON "TransactionSplit"("transactionId");

-- CreateIndex
CREATE INDEX "TransactionSplit_userId_projectId_idx" ON "TransactionSplit"("userId", "projectId");

-- CreateIndex
CREATE INDEX "TransactionSplit_userId_categoryId_idx" ON "TransactionSplit"("userId", "categoryId");

-- AddForeignKey
ALTER TABLE "TransactionSplit" ADD CONSTRAINT "TransactionSplit_transactionId_fkey" FOREIGN KEY ("transactionId") REFERENCES "Transaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransactionSplit" ADD CONSTRAINT "TransactionSplit_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransactionSplit" ADD CONSTRAINT "TransactionSplit_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TransactionSplit" ADD CONSTRAINT "TransactionSplit_debtId_fkey" FOREIGN KEY ("debtId") REFERENCES "Debt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

COMMIT;
